use crate::padding::{Padding, PlotRect};
use std::fmt;

/// Default height (in device pixels) for a zero-value flat stub.
pub const ZERO_STUB_HEIGHT_PX: f32 = 2.0;

/// Default minimum slot width (bar plus gap, in physical pixels) for [`Overflow::Aggregate`].
pub const DEFAULT_MIN_SLOT_PX: f32 = 4.0;

/// Aggregation function used when [`Overflow::Aggregate`] groups consecutive values.
///
/// There is intentionally no `Default` implementation so callers specify semantics explicitly.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum AggregateFn {
    Sum,
    Mean,
    Last,
}

/// Strategy for handling bar series with more values than fit in the plot width.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub enum Overflow {
    /// Draw one column per physical pixel spanning `[min(0, low), max(0, high)]`.
    MinMax,
    /// Group consecutive values into equal-sized buckets (last may be smaller) so each slot
    /// is at least `min_slot_px` physical pixels wide.
    Aggregate {
        func: AggregateFn,
        min_slot_px: f32,
    },
}

impl Overflow {
    /// Construct [`Overflow::Aggregate`] using [`DEFAULT_MIN_SLOT_PX`] (`4.0`).
    #[inline]
    pub const fn aggregate(func: AggregateFn) -> Self {
        Self::Aggregate {
            func,
            min_slot_px: DEFAULT_MIN_SLOT_PX,
        }
    }
}

impl Default for Overflow {
    fn default() -> Self {
        Self::MinMax
    }
}

/// Aggregated or raw value represented by a single [`BarBucket`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum BarBucketValue {
    /// All values in the bucket were non-finite (`NaN` / `±inf`).
    Missing,
    /// A single value (unbucketed bar or aggregated result).
    Single(f64),
    /// Lowest and highest finite values inside a physical-pixel minmax column.
    MinMax { low: f64, high: f64 },
}

/// A single rendered slot produced by [`bucket_bar_values`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BarBucket {
    /// Slot index in the bucketed series (equals raw index when unbucketed).
    pub slot: usize,
    /// Inclusive start index into the original `values` slice.
    pub start_index: usize,
    /// Exclusive end index into the original `values` slice.
    pub end_index: usize,
    /// Value payload for this slot.
    pub value: BarBucketValue,
}

impl BarBucket {
    #[inline]
    pub fn is_missing(&self) -> bool {
        matches!(self.value, BarBucketValue::Missing)
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.end_index.saturating_sub(self.start_index)
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Output of the pure bucketing stage, shared by layout, GPU rendering, and hit-testing.
#[derive(Debug, Clone, PartialEq)]
pub struct BarBuckets {
    /// `true` when values were grouped due to overflow; `false` when drawn 1:1.
    pub is_bucketed: bool,
    /// `true` when rendered as gapless 1-physical-pixel minmax columns.
    pub is_minmax_columns: bool,
    /// Contiguous slots covering `[0, values.len())`.
    pub buckets: Vec<BarBucket>,
    /// Value range computed from the bucketed values, always anchored to include `0.0`.
    pub range: BarRange,
}

impl BarBuckets {
    #[inline]
    pub fn total_slots(&self) -> usize {
        self.buckets.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.buckets.is_empty()
    }

    #[inline]
    pub fn get(&self, slot: usize) -> Option<&BarBucket> {
        self.buckets.get(slot)
    }

    /// Build compact GPU instances `[slot_index, value]` from these buckets.
    ///
    /// For [`BarBucketValue::MinMax`], emits separate positive/negative segments (or a single
    /// `0.0` stub when `low == 0.0 && high == 0.0`). Missing buckets are skipped.
    pub fn gpu_instances(&self) -> Vec<BarGpuInstance> {
        let mut instances = Vec::with_capacity(self.buckets.len());
        for bucket in &self.buckets {
            let slot_index = bucket.slot as f32;
            match bucket.value {
                BarBucketValue::Missing => {}
                BarBucketValue::Single(v) => {
                    instances.push(BarGpuInstance {
                        slot_index,
                        value: v as f32,
                    });
                }
                BarBucketValue::MinMax { low, high } => {
                    if high > 0.0 {
                        instances.push(BarGpuInstance {
                            slot_index,
                            value: high as f32,
                        });
                    }
                    if low < 0.0 {
                        instances.push(BarGpuInstance {
                            slot_index,
                            value: low as f32,
                        });
                    }
                    if low == 0.0 && high == 0.0 {
                        instances.push(BarGpuInstance {
                            slot_index,
                            value: 0.0,
                        });
                    }
                }
            }
        }
        instances
    }
}

/// Compute the zero-anchored value range from bucketed values.
///
/// - `min = min(0, lowest finite bucket value)`
/// - `max = max(0, highest finite bucket value)`
/// - If both are zero (empty, all-zero, or all-missing), returns `[0.0, 1.0]`.
pub fn compute_bucket_range(buckets: &[BarBucket]) -> BarRange {
    let mut min = 0.0_f64;
    let mut max = 0.0_f64;

    for bucket in buckets {
        match bucket.value {
            BarBucketValue::Missing => {}
            BarBucketValue::Single(v) => {
                if !v.is_finite() {
                    continue;
                }
                if v < min {
                    min = v;
                }
                if v > max {
                    max = v;
                }
            }
            BarBucketValue::MinMax { low, high } => {
                if low.is_finite() && low < min {
                    min = low;
                }
                if high.is_finite() && high > max {
                    max = high;
                }
            }
        }
    }

    if min == 0.0 && max == 0.0 {
        max = 1.0;
    }

    BarRange { min, max }
}

/// Pure bucketing function shared by CPU layout, GPU rendering, and hit-testing.
///
/// `plot_width_px` must be the inner plot width in **physical** pixels (after DPR-scaled padding).
/// When values already fit without overflowing, no bucketing is performed and slots map 1:1.
pub fn bucket_bar_values(values: &[f64], plot_width_px: f32, overflow: Overflow) -> BarBuckets {
    let n = values.len();
    if n == 0 {
        return BarBuckets {
            is_bucketed: false,
            is_minmax_columns: false,
            buckets: Vec::new(),
            range: BarRange { min: 0.0, max: 1.0 },
        };
    }

    let make_unbucketed = || {
        let mut buckets = Vec::with_capacity(n);
        for (i, &v) in values.iter().enumerate() {
            let value = if v.is_finite() {
                BarBucketValue::Single(v)
            } else {
                BarBucketValue::Missing
            };
            buckets.push(BarBucket {
                slot: i,
                start_index: i,
                end_index: i + 1,
                value,
            });
        }
        let range = compute_bucket_range(&buckets);
        BarBuckets {
            is_bucketed: false,
            is_minmax_columns: false,
            buckets,
            range,
        }
    };

    if !plot_width_px.is_finite() || plot_width_px <= 0.0 {
        return make_unbucketed();
    }

    match overflow {
        Overflow::MinMax => {
            let max_cols = (plot_width_px.floor() as usize).max(1);
            if n <= max_cols {
                return make_unbucketed();
            }

            let mut buckets = Vec::with_capacity(max_cols);
            for col in 0..max_cols {
                let start = ((col as u128 * n as u128) / max_cols as u128) as usize;
                let end = (((col + 1) as u128 * n as u128) / max_cols as u128) as usize;

                let mut low = f64::INFINITY;
                let mut high = f64::NEG_INFINITY;
                let mut has_finite = false;

                for &v in &values[start..end] {
                    if !v.is_finite() {
                        continue;
                    }
                    has_finite = true;
                    if v < low {
                        low = v;
                    }
                    if v > high {
                        high = v;
                    }
                }

                let value = if has_finite {
                    BarBucketValue::MinMax { low, high }
                } else {
                    BarBucketValue::Missing
                };
                buckets.push(BarBucket {
                    slot: col,
                    start_index: start,
                    end_index: end,
                    value,
                });
            }

            let range = compute_bucket_range(&buckets);
            BarBuckets {
                is_bucketed: true,
                is_minmax_columns: true,
                buckets,
                range,
            }
        }
        Overflow::Aggregate { func, min_slot_px } => {
            let min_slot = if min_slot_px.is_finite() && min_slot_px > 0.0 {
                min_slot_px as f64
            } else {
                DEFAULT_MIN_SLOT_PX as f64
            };
            let max_slots = ((plot_width_px as f64 / min_slot).floor() as usize).max(1);
            if n <= max_slots {
                return make_unbucketed();
            }

            let bucket_size = n.div_ceil(max_slots);
            let bucket_count = n.div_ceil(bucket_size);
            let mut buckets = Vec::with_capacity(bucket_count);

            for b in 0..bucket_count {
                let start = b * bucket_size;
                let end = (start + bucket_size).min(n);

                let mut sum = 0.0_f64;
                let mut count = 0_usize;
                let mut last = 0.0_f64;

                for &v in &values[start..end] {
                    if !v.is_finite() {
                        continue;
                    }
                    sum += v;
                    count += 1;
                    last = v;
                }

                let value = if count == 0 {
                    BarBucketValue::Missing
                } else {
                    let combined = match func {
                        AggregateFn::Sum => sum,
                        AggregateFn::Mean => sum / count as f64,
                        AggregateFn::Last => last,
                    };
                    BarBucketValue::Single(combined)
                };

                buckets.push(BarBucket {
                    slot: b,
                    start_index: start,
                    end_index: end,
                    value,
                });
            }

            let range = compute_bucket_range(&buckets);
            BarBuckets {
                is_bucketed: true,
                is_minmax_columns: false,
                buckets,
                range,
            }
        }
    }
}

/// Error returned when constructing or updating a [`BarSeries`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BarSeriesError {
    /// `labels` was provided with a different length than `values`.
    LabelLengthMismatch { values: usize, labels: usize },
}

impl fmt::Display for BarSeriesError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::LabelLengthMismatch { values, labels } => write!(
                f,
                "BarSeries label length ({labels}) does not match values length ({values})"
            ),
        }
    }
}

impl std::error::Error for BarSeriesError {}

/// Standalone signed bar series data (no timestamps or OHLC required).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BarSeries {
    pub values: Vec<f64>,
    pub labels: Option<Vec<String>>, // same length as values
}

impl BarSeries {
    /// Create a validated `BarSeries`, rejecting mismatched label lengths.
    pub fn new(values: Vec<f64>, labels: Option<Vec<String>>) -> Result<Self, BarSeriesError> {
        let series = Self { values, labels };
        series.validate()?;
        Ok(series)
    }

    /// Create an empty `BarSeries`.
    pub fn empty() -> Self {
        Self {
            values: Vec::new(),
            labels: None,
        }
    }

    /// Validate that optional `labels` match `values.len()`.
    pub fn validate(&self) -> Result<(), BarSeriesError> {
        if let Some(ref labels) = self.labels {
            if labels.len() != self.values.len() {
                return Err(BarSeriesError::LabelLengthMismatch {
                    values: self.values.len(),
                    labels: labels.len(),
                });
            }
        }
        Ok(())
    }

    /// Replace values and optional labels atomically after validation.
    pub fn set_data(
        &mut self,
        values: Vec<f64>,
        labels: Option<Vec<String>>,
    ) -> Result<(), BarSeriesError> {
        if let Some(ref lbls) = labels {
            if lbls.len() != values.len() {
                return Err(BarSeriesError::LabelLengthMismatch {
                    values: values.len(),
                    labels: lbls.len(),
                });
            }
        }
        self.values = values;
        self.labels = labels;
        Ok(())
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.values.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.values.is_empty()
    }

    /// Return the label for `index`, if present.
    #[inline]
    pub fn label(&self, index: usize) -> Option<&str> {
        self.labels
            .as_ref()
            .and_then(|labels| labels.get(index))
            .map(String::as_str)
    }

    /// Compute the vertical value range, always anchored to include zero.
    ///
    /// - `min = min(0, lowest finite value)`
    /// - `max = max(0, highest finite value)`
    /// - If both are zero (empty, all-zero, or all-NaN), returns `[0.0, 1.0]`.
    pub fn value_range(&self) -> BarRange {
        let mut min = 0.0_f64;
        let mut max = 0.0_f64;

        for &v in &self.values {
            if !v.is_finite() {
                continue;
            }
            if v < min {
                min = v;
            }
            if v > max {
                max = v;
            }
        }

        if min == 0.0 && max == 0.0 {
            max = 1.0;
        }

        BarRange { min, max }
    }

    /// Compute pixel-snapped bar rectangles at `dpr = 1.0`.
    pub fn compute_layout(
        &self,
        width_px: f32,
        height_px: f32,
        style: &BarStyle,
    ) -> BarSeriesLayout {
        self.compute_layout_at_dpr(width_px, height_px, 1.0, style)
    }

    /// Bucket `self.values` for an inner plot width in **physical** pixels.
    #[inline]
    pub fn compute_buckets(&self, plot_width_px: f32, overflow: Overflow) -> BarBuckets {
        bucket_bar_values(&self.values, plot_width_px, overflow)
    }

    /// Compute pixel-snapped bar rectangles in top-left device pixel coordinates,
    /// applying `style.padding` scaled by `dpr`.
    ///
    /// - If the padded plot area is empty, returns no bars (never negative sizes).
    /// - `NaN` (and non-finite) values / all-NaN buckets produce no bar.
    /// - `0.0` values produce a `2px` grey stub centered on the zero baseline.
    /// - Any non-zero finite value is guaranteed at least `1.0` px of height.
    pub fn compute_layout_at_dpr(
        &self,
        width_px: f32,
        height_px: f32,
        dpr: f32,
        style: &BarStyle,
    ) -> BarSeriesLayout {
        let pad = style.padding.to_physical(dpr);
        let plot_rect = pad.inset_rect(width_px, height_px);
        let buckets = bucket_bar_values(&self.values, plot_rect.width, style.overflow);
        Self::compute_layout_from_buckets(width_px, height_px, dpr, style, buckets)
    }

    /// Compute pixel-snapped bar rectangles reusing precomputed [`BarBuckets`].
    pub fn compute_layout_from_buckets(
        width_px: f32,
        height_px: f32,
        dpr: f32,
        style: &BarStyle,
        buckets: BarBuckets,
    ) -> BarSeriesLayout {
        let pad = style.padding.to_physical(dpr);
        let plot_rect = pad.inset_rect(width_px, height_px);
        let range = buckets.range;
        let total_slots = buckets.total_slots();
        let is_bucketed = buckets.is_bucketed;
        let is_minmax_columns = buckets.is_minmax_columns;

        if total_slots == 0 || plot_rect.is_empty() {
            let span = range.span();
            let zero_y = (plot_rect.y + ((range.max / span) * plot_rect.height as f64) as f32)
                .round()
                .clamp(plot_rect.y, plot_rect.bottom());
            return BarSeriesLayout {
                width_px,
                height_px,
                plot_rect,
                range,
                zero_y,
                slot_width: 0.0,
                bar_width: 0.0,
                total_slots,
                is_bucketed,
                is_minmax_columns,
                buckets,
                bars: Vec::new(),
            };
        }

        let gap = if style.gap_ratio.is_finite() {
            style.gap_ratio.clamp(0.0, 0.999)
        } else {
            0.0
        };

        let slot_width = if is_minmax_columns {
            1.0
        } else {
            plot_rect.width / total_slots as f32
        };
        let raw_bar_width = if is_minmax_columns {
            1.0
        } else {
            slot_width * (1.0 - gap)
        };
        let span = range.span();
        let plot_top = plot_rect.y;
        let plot_bottom = plot_rect.bottom();
        let plot_left = plot_rect.x;
        let plot_right = plot_rect.right();

        let zero_y = (plot_top + (((range.max / span) * plot_rect.height as f64).round() as f32))
            .clamp(plot_top, plot_bottom);

        let compute_segment = |value: f64| -> (f32, f32, bool) {
            if value > 0.0 {
                let raw_top = (plot_top
                    + (((range.max - value) / span) * plot_rect.height as f64).round() as f32)
                    .clamp(plot_top, plot_bottom);
                let mut top = raw_top.clamp(plot_top, zero_y);
                let mut bottom = zero_y;
                if bottom - top < 1.0 {
                    if bottom >= plot_top + 1.0 {
                        top = bottom - 1.0;
                    } else {
                        top = plot_top;
                        bottom = (plot_top + 1.0).min(plot_bottom);
                    }
                }
                (top, bottom - top, false)
            } else if value < 0.0 {
                let raw_bottom = (plot_top
                    + (((range.max - value) / span) * plot_rect.height as f64).round() as f32)
                    .clamp(plot_top, plot_bottom);
                let mut top = zero_y;
                let mut bottom = raw_bottom.clamp(zero_y, plot_bottom);
                if bottom - top < 1.0 {
                    if top + 1.0 <= plot_bottom {
                        bottom = top + 1.0;
                    } else {
                        bottom = plot_bottom;
                        top = (plot_bottom - 1.0).max(plot_top);
                    }
                }
                (top, bottom - top, false)
            } else {
                // Zero value renders as a crisp 2px grey stub to distinguish from NaN
                let stub_h = ZERO_STUB_HEIGHT_PX.min(plot_rect.height);
                let max_top = (plot_bottom - stub_h).max(plot_top);
                let top = (zero_y - (stub_h * 0.5).floor()).clamp(plot_top, max_top);
                (top, stub_h, true)
            }
        };

        let mut bars = Vec::with_capacity(total_slots);
        for bucket in &buckets.buckets {
            let index = bucket.slot;
            let (x0, width) = if is_minmax_columns {
                let max_x0 = (plot_right - 1.0).max(plot_left);
                let x0 = (plot_left + index as f32).clamp(plot_left, max_x0);
                let x1 = (x0 + 1.0).min(plot_right);
                let width = (x1 - x0).max(if plot_rect.width >= 1.0 { 1.0 } else { 0.0 });
                (x0, width)
            } else {
                let raw_x0 = plot_left + index as f32 * slot_width + slot_width * gap * 0.5;
                let max_x0 = (plot_right - 1.0).max(plot_left);
                let x0 = raw_x0.round().clamp(plot_left, max_x0);
                let x1 = (raw_x0 + raw_bar_width)
                    .round()
                    .max(x0 + 1.0)
                    .min(plot_right);
                let width = (x1 - x0).max(if plot_rect.width >= 1.0 { 1.0 } else { 0.0 });
                (x0, width)
            };

            match bucket.value {
                BarBucketValue::Missing => {}
                BarBucketValue::Single(value) => {
                    let (y, height, is_zero_stub) = compute_segment(value);
                    bars.push(BarRect {
                        index,
                        value,
                        x: x0,
                        y,
                        width,
                        height,
                        is_positive: value >= 0.0,
                        is_zero_stub,
                    });
                }
                BarBucketValue::MinMax { low, high } => {
                    if high > 0.0 {
                        let (y, height, is_zero_stub) = compute_segment(high);
                        bars.push(BarRect {
                            index,
                            value: high,
                            x: x0,
                            y,
                            width,
                            height,
                            is_positive: true,
                            is_zero_stub,
                        });
                    }
                    if low < 0.0 {
                        let (y, height, is_zero_stub) = compute_segment(low);
                        bars.push(BarRect {
                            index,
                            value: low,
                            x: x0,
                            y,
                            width,
                            height,
                            is_positive: false,
                            is_zero_stub,
                        });
                    }
                    if low == 0.0 && high == 0.0 {
                        let (y, height, is_zero_stub) = compute_segment(0.0);
                        bars.push(BarRect {
                            index,
                            value: 0.0,
                            x: x0,
                            y,
                            width,
                            height,
                            is_positive: true,
                            is_zero_stub,
                        });
                    }
                }
            }
        }

        BarSeriesLayout {
            width_px,
            height_px,
            plot_rect,
            range,
            zero_y,
            slot_width,
            bar_width: raw_bar_width,
            total_slots,
            is_bucketed,
            is_minmax_columns,
            buckets,
            bars,
        }
    }

    /// Build compact GPU instances `[slot_index, value]` for instanced rendering.
    pub fn gpu_instances(&self) -> Vec<BarGpuInstance> {
        self.values
            .iter()
            .enumerate()
            .map(|(i, &v)| BarGpuInstance {
                slot_index: i as f32,
                value: v as f32,
            })
            .collect()
    }

    /// Hit-test a point in device pixels against the padded plot area of `layout`.
    /// Returns the bucket/slot index, or `None` outside the plot rect or over missing buckets.
    pub fn hit_test_in_layout(&self, layout: &BarSeriesLayout, px: f32, py: f32) -> Option<usize> {
        layout.hit_test_bucket(px, py).map(|b| b.slot)
    }
}

/// Visual styling for a signed bar series.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BarStyle {
    pub positive: [f32; 4],
    pub negative: [f32; 4],
    pub zero_stub_color: [f32; 4],
    pub gap_ratio: f32, // share of each slot left empty, e.g. 0.2
    pub show_zero_line: bool,
    pub show_tooltip: bool,
    pub padding: Padding,
    pub overflow: Overflow,
}

impl Default for BarStyle {
    fn default() -> Self {
        Self {
            positive: [0.0314, 0.600, 0.506, 1.0],       // #089981
            negative: [0.937, 0.325, 0.314, 1.0],        // #ef5350
            zero_stub_color: [0.471, 0.482, 0.525, 0.85], // #787b86
            gap_ratio: 0.2,
            show_zero_line: true,
            show_tooltip: true,
            padding: Padding::minimal_default(),
            overflow: Overflow::MinMax,
        }
    }
}

/// Value range anchored to include zero (`span() > 0.0`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BarRange {
    pub min: f64,
    pub max: f64,
}

impl BarRange {
    #[inline]
    pub fn span(&self) -> f64 {
        let s = self.max - self.min;
        if s > 0.0 && s.is_finite() {
            s
        } else {
            1.0
        }
    }
}

/// Pixel-snapped layout rectangle for a single bar (origin at top-left).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BarRect {
    pub index: usize,
    pub value: f64,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub is_positive: bool,
    pub is_zero_stub: bool,
}

/// Full computed layout for a [`BarSeries`] at a given pixel size.
#[derive(Debug, Clone, PartialEq)]
pub struct BarSeriesLayout {
    pub width_px: f32,
    pub height_px: f32,
    pub plot_rect: PlotRect,
    pub range: BarRange,
    pub zero_y: f32,
    pub slot_width: f32,
    pub bar_width: f32,
    pub total_slots: usize,
    pub is_bucketed: bool,
    pub is_minmax_columns: bool,
    pub buckets: BarBuckets,
    pub bars: Vec<BarRect>,
}

impl BarSeriesLayout {
    /// Map a device-pixel coordinate inside `plot_rect` to its slot index.
    pub fn hit_test_slot(&self, px: f32, py: f32) -> Option<usize> {
        if self.total_slots == 0 || !self.plot_rect.contains(px, py) || self.slot_width <= 0.0 {
            return None;
        }
        let raw = ((px - self.plot_rect.x) / self.slot_width).floor() as isize;
        Some(raw.clamp(0, self.total_slots as isize - 1) as usize)
    }

    /// Map a device-pixel coordinate inside `plot_rect` to its non-missing [`BarBucket`].
    pub fn hit_test_bucket(&self, px: f32, py: f32) -> Option<&BarBucket> {
        let slot = self.hit_test_slot(px, py)?;
        let bucket = self.buckets.get(slot)?;
        if bucket.is_missing() {
            None
        } else {
            Some(bucket)
        }
    }
}

/// Per-bar GPU instance data uploaded to the vertex buffer.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub struct BarGpuInstance {
    pub slot_index: f32,
    pub value: f32,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn is_snapped(v: f32) -> bool {
        (v - v.round()).abs() < 1e-5
    }

    fn unpadded_style() -> BarStyle {
        BarStyle {
            padding: Padding::zero(),
            ..Default::default()
        }
    }

    #[test]
    fn rejects_mismatched_label_length() {
        let err = BarSeries::new(vec![1.0, 2.0], Some(vec!["a".into()])).unwrap_err();
        assert_eq!(
            err,
            BarSeriesError::LabelLengthMismatch {
                values: 2,
                labels: 1
            }
        );

        let mut series = BarSeries::new(vec![1.0], Some(vec!["a".into()])).unwrap();
        let err = series
            .set_data(vec![1.0, 2.0, 3.0], Some(vec!["x".into(), "y".into()]))
            .unwrap_err();
        assert_eq!(
            err,
            BarSeriesError::LabelLengthMismatch {
                values: 3,
                labels: 2
            }
        );
        assert_eq!(series.values, vec![1.0]);
        assert_eq!(series.labels, Some(vec!["a".into()]));
    }

    #[test]
    fn empty_series_and_oversized_padding() {
        let empty = BarSeries::empty();
        let layout = empty.compute_layout(200.0, 100.0, &unpadded_style());
        assert_eq!(layout.range, BarRange { min: 0.0, max: 1.0 });
        assert_eq!(layout.zero_y, 100.0);
        assert!(layout.bars.is_empty());

        let series = BarSeries::new(vec![10.0, -10.0], None).unwrap();
        let tiny = series.compute_layout(
            12.0,
            12.0,
            &BarStyle {
                padding: Padding::all(8.0),
                ..Default::default()
            },
        );
        assert!(tiny.plot_rect.is_empty());
        assert_eq!(tiny.plot_rect.width, 0.0);
        assert_eq!(tiny.plot_rect.height, 0.0);
        assert!(tiny.bars.is_empty());
    }

    #[test]
    fn all_zero_uses_unit_range_and_2px_stubs() {
        let series = BarSeries::new(vec![0.0, 0.0, 0.0], None).unwrap();
        let layout = series.compute_layout(300.0, 100.0, &unpadded_style());
        assert_eq!(layout.range, BarRange { min: 0.0, max: 1.0 });
        assert_eq!(layout.range.span(), 1.0);
        assert_eq!(layout.zero_y, 100.0);
        assert_eq!(layout.bars.len(), 3);
        assert!(layout.bars.iter().all(|b| b.is_zero_stub && b.height == 2.0));
        assert!(layout.bars.iter().all(|b| b.y >= 0.0 && b.y + b.height <= 100.0));
    }

    #[test]
    fn all_positive_anchors_zero_at_bottom() {
        let series = BarSeries::new(vec![10.0, 20.0, 40.0], None).unwrap();
        let layout = series.compute_layout(300.0, 100.0, &unpadded_style());
        assert_eq!(layout.range, BarRange { min: 0.0, max: 40.0 });
        assert_eq!(layout.zero_y, 100.0);
        assert_eq!(layout.bars.len(), 3);

        for b in &layout.bars {
            assert!(b.is_positive && !b.is_zero_stub);
            assert!(is_snapped(b.x) && is_snapped(b.y) && is_snapped(b.width) && is_snapped(b.height));
            assert_eq!(b.y + b.height, layout.zero_y);
        }
        assert_eq!(layout.bars[0].height, 25.0);
        assert_eq!(layout.bars[1].height, 50.0);
        assert_eq!(layout.bars[2].height, 100.0);
        assert_eq!(layout.bars[2].y, 0.0);
    }

    #[test]
    fn all_negative_anchors_zero_at_top_with_padding() {
        let style = BarStyle {
            padding: Padding::all(8.0),
            ..Default::default()
        };
        let series = BarSeries::new(vec![-5.0, -20.0, -10.0], None).unwrap();
        let layout = series.compute_layout(460.0, 220.0, &style);
        assert_eq!(layout.range, BarRange { min: -20.0, max: 0.0 });
        assert_eq!(layout.plot_rect.y, 8.0);
        assert_eq!(layout.zero_y, 8.0);
        assert_eq!(layout.bars.len(), 3);

        for b in &layout.bars {
            assert!(!b.is_positive && !b.is_zero_stub);
            assert_eq!(b.y, layout.zero_y);
            assert!(b.x >= layout.plot_rect.x && b.x + b.width <= layout.plot_rect.right());
            assert!(b.y + b.height <= layout.plot_rect.bottom());
            assert!(is_snapped(b.x) && is_snapped(b.y) && is_snapped(b.width) && is_snapped(b.height));
        }
        assert_eq!(layout.bars[1].y + layout.bars[1].height, 212.0);
    }

    #[test]
    fn mixed_values_split_around_zero_baseline() {
        let series = BarSeries::new(vec![-50.0, 50.0, -25.0, 0.0], None).unwrap();
        let layout = series.compute_layout(400.0, 100.0, &unpadded_style());
        assert_eq!(layout.range, BarRange { min: -50.0, max: 50.0 });
        assert_eq!(layout.zero_y, 50.0);
        assert_eq!(layout.bars.len(), 4);

        assert_eq!((layout.bars[0].y, layout.bars[0].height), (50.0, 50.0));
        assert_eq!((layout.bars[1].y, layout.bars[1].height), (0.0, 50.0));
        assert_eq!((layout.bars[2].y, layout.bars[2].height), (50.0, 25.0));
        assert!(layout.bars[3].is_zero_stub);
        assert_eq!(layout.bars[3].height, 2.0);
    }

    #[test]
    fn single_value_positive_and_negative() {
        let style = BarStyle {
            gap_ratio: 0.2,
            padding: Padding::zero(),
            ..Default::default()
        };

        let pos = BarSeries::new(vec![42.0], Some(vec!["Mon".into()])).unwrap();
        let lp = pos.compute_layout(100.0, 80.0, &style);
        assert_eq!(lp.bars.len(), 1);
        assert_eq!(lp.bars[0].x, 10.0);
        assert_eq!(lp.bars[0].width, 80.0);
        assert_eq!(lp.bars[0].y, 0.0);
        assert_eq!(lp.bars[0].height, 80.0);

        let neg = BarSeries::new(vec![-42.0], None).unwrap();
        let ln = neg.compute_layout(100.0, 80.0, &style);
        assert_eq!(ln.bars[0].y, 0.0);
        assert_eq!(ln.bars[0].height, 80.0);
    }

    #[test]
    fn nan_skipped_and_tiny_nonzero_gets_min_1px() {
        let series = BarSeries::new(vec![1000.0, f64::NAN, 0.001, -0.001, 0.0], None).unwrap();
        let layout = series.compute_layout(400.0, 100.0, &unpadded_style());
        assert_eq!(layout.bars.len(), 4);
        assert_eq!(layout.bars[0].index, 0);
        assert_eq!(layout.bars[1].index, 2);
        assert_eq!(layout.bars[2].index, 3);
        assert_eq!(layout.bars[3].index, 4);

        assert!(layout.bars[1].height >= 1.0 && !layout.bars[1].is_zero_stub);
        assert!(layout.bars[2].height >= 1.0 && !layout.bars[2].is_zero_stub);
        assert!(layout.bars[3].is_zero_stub && layout.bars[3].height == 2.0);
    }

    #[test]
    fn five_hundred_bars_in_460px_card_stay_visible_and_in_bounds() {
        let values: Vec<f64> = (0..500)
            .map(|i| {
                if i % 50 == 0 {
                    0.0
                } else {
                    ((i as f64 * 0.37).sin()) * 1000.0
                }
            })
            .collect();
        let series = BarSeries::new(values, None).unwrap();
        let style = BarStyle {
            padding: Padding::all(8.0),
            ..Default::default()
        };
        let layout = series.compute_layout(460.0, 220.0, &style);

        // plot_rect is 444x204 physical px -> 444 minmax columns covering all 500 values
        assert!(layout.is_bucketed);
        assert!(layout.is_minmax_columns);
        assert_eq!(layout.total_slots, 444);
        assert_eq!(layout.buckets.buckets.first().unwrap().start_index, 0);
        assert_eq!(layout.buckets.buckets.last().unwrap().end_index, 500);
        assert!(!layout.bars.is_empty());
        for b in &layout.bars {
            assert_eq!(b.width, 1.0, "minmax column {} should be 1px wide", b.index);
            assert!(b.height >= 1.0, "bar {} vanished vertically", b.index);
            assert!(b.x >= layout.plot_rect.x && b.x + b.width <= layout.plot_rect.right());
            assert!(b.y >= layout.plot_rect.y && b.y + b.height <= layout.plot_rect.bottom());
            assert!(is_snapped(b.x) && is_snapped(b.y) && is_snapped(b.width) && is_snapped(b.height));
        }
    }

    #[test]
    fn overflow_empty_and_single_value() {
        let empty = BarSeries::empty();
        for overflow in [
            Overflow::MinMax,
            Overflow::aggregate(AggregateFn::Sum),
            Overflow::aggregate(AggregateFn::Mean),
            Overflow::aggregate(AggregateFn::Last),
        ] {
            let b = empty.compute_buckets(444.0, overflow);
            assert!(!b.is_bucketed);
            assert!(b.is_empty());
            assert_eq!(b.range, BarRange { min: 0.0, max: 1.0 });
        }

        let one = BarSeries::new(vec![-42.0], None).unwrap();
        for overflow in [
            Overflow::MinMax,
            Overflow::aggregate(AggregateFn::Sum),
            Overflow::aggregate(AggregateFn::Mean),
            Overflow::aggregate(AggregateFn::Last),
        ] {
            let b = one.compute_buckets(444.0, overflow);
            assert!(!b.is_bucketed);
            assert_eq!(b.total_slots(), 1);
            assert_eq!(b.buckets[0].value, BarBucketValue::Single(-42.0));
            assert_eq!(b.range, BarRange { min: -42.0, max: 0.0 });
        }
    }

    #[test]
    fn overflow_exact_fit_and_one_more_than_fits() {
        // MinMax: plot width 100 -> 100 fits, 101 overflows into 100 columns
        let exact_mm = BarSeries::new((1..=100).map(|i| i as f64).collect(), None).unwrap();
        let l_exact_mm = exact_mm.compute_layout(100.0, 80.0, &unpadded_style());
        assert!(!l_exact_mm.is_bucketed);
        assert!(!l_exact_mm.is_minmax_columns);
        assert_eq!(l_exact_mm.total_slots, 100);
        assert_eq!(l_exact_mm.bars.len(), 100);

        let over_mm = BarSeries::new((1..=101).map(|i| i as f64).collect(), None).unwrap();
        let l_over_mm = over_mm.compute_layout(100.0, 80.0, &unpadded_style());
        assert!(l_over_mm.is_bucketed);
        assert!(l_over_mm.is_minmax_columns);
        assert_eq!(l_over_mm.total_slots, 100);
        assert_eq!(l_over_mm.buckets.buckets.first().unwrap().start_index, 0);
        assert_eq!(l_over_mm.buckets.buckets.last().unwrap().end_index, 101);
        // Verify contiguous non-overlapping partition across all 101 values
        for pair in l_over_mm.buckets.buckets.windows(2) {
            assert_eq!(pair[0].end_index, pair[1].start_index);
        }

        // Aggregate: plot width 400, min_slot_px 4 -> 100 fits, 101 overflows into 51 buckets (50x2 + 1x1)
        let agg_style = BarStyle {
            padding: Padding::zero(),
            overflow: Overflow::aggregate(AggregateFn::Sum),
            ..Default::default()
        };
        let exact_agg = BarSeries::new((1..=100).map(|i| i as f64).collect(), None).unwrap();
        let l_exact_agg = exact_agg.compute_layout(400.0, 80.0, &agg_style);
        assert!(!l_exact_agg.is_bucketed);
        assert_eq!(l_exact_agg.total_slots, 100);
        assert_eq!(l_exact_agg.slot_width, 4.0);

        let over_agg = BarSeries::new((1..=101).map(|i| i as f64).collect(), None).unwrap();
        let l_over_agg = over_agg.compute_layout(400.0, 80.0, &agg_style);
        assert!(l_over_agg.is_bucketed);
        assert!(!l_over_agg.is_minmax_columns);
        assert_eq!(l_over_agg.total_slots, 51);
        assert!(l_over_agg.slot_width >= 4.0);
        // First 50 buckets have size 2, uneven last bucket has size 1
        assert!(l_over_agg.buckets.buckets[..50].iter().all(|b| b.len() == 2));
        let last = l_over_agg.buckets.buckets.last().unwrap();
        assert_eq!((last.start_index, last.end_index, last.len()), (100, 101, 1));
        assert_eq!(last.value, BarBucketValue::Single(101.0));
        // Value range comes from bucketed sums: max bucket sum is 99 + 100 = 199 (not 101!)
        assert_eq!(l_over_agg.range, BarRange { min: 0.0, max: 199.0 });
    }

    #[test]
    fn overflow_minmax_dual_segment_and_all_negative_and_all_nan() {
        // Dual segment column: positive and negative in same column emit 2 BarRects sharing slot
        let mixed = BarSeries::new(vec![-50.0, 80.0, -30.0, -10.0], None).unwrap();
        let l_mixed = mixed.compute_layout(2.0, 100.0, &unpadded_style());
        assert!(l_mixed.is_bucketed);
        assert!(l_mixed.is_minmax_columns);
        assert_eq!(l_mixed.total_slots, 2);
        assert_eq!(
            l_mixed.buckets.buckets[0].value,
            BarBucketValue::MinMax {
                low: -50.0,
                high: 80.0
            }
        );
        assert_eq!(
            l_mixed.buckets.buckets[1].value,
            BarBucketValue::MinMax {
                low: -30.0,
                high: -10.0
            }
        );
        // Col 0 emits both positive (80) and negative (-50); col 1 emits only negative (-30)
        assert_eq!(l_mixed.bars.len(), 3);
        assert_eq!(l_mixed.bars[0].index, 0);
        assert!(l_mixed.bars[0].is_positive);
        assert_eq!(l_mixed.bars[1].index, 0);
        assert!(!l_mixed.bars[1].is_positive);
        assert_eq!(l_mixed.bars[2].index, 1);
        assert!(!l_mixed.bars[2].is_positive);
        // GPU instances emit the same 3 segments
        assert_eq!(l_mixed.buckets.gpu_instances().len(), 3);

        // All negative anchors zero at top
        let all_neg = BarSeries::new(vec![-10.0, -40.0, -20.0, -5.0], None).unwrap();
        let l_neg = all_neg.compute_layout(2.0, 100.0, &unpadded_style());
        assert_eq!(l_neg.range, BarRange { min: -40.0, max: 0.0 });
        assert_eq!(l_neg.zero_y, 0.0);
        assert!(l_neg.bars.iter().all(|b| !b.is_positive && b.y == 0.0));

        // All NaN -> missing buckets (not zero), range [0, 1], hit-test returns None
        let all_nan = BarSeries::new(vec![f64::NAN; 10], None).unwrap();
        for overflow in [
            Overflow::MinMax,
            Overflow::aggregate(AggregateFn::Sum),
            Overflow::aggregate(AggregateFn::Mean),
            Overflow::aggregate(AggregateFn::Last),
        ] {
            let l_nan = all_nan.compute_layout(4.0, 100.0, &BarStyle {
                padding: Padding::zero(),
                overflow,
                ..Default::default()
            });
            assert!(l_nan.bars.is_empty());
            assert_eq!(l_nan.range, BarRange { min: 0.0, max: 1.0 });
            assert!(l_nan.buckets.buckets.iter().all(|b| b.is_missing()));
            assert_eq!(all_nan.hit_test_in_layout(&l_nan, 2.0, 50.0), None);
        }
    }

    #[test]
    fn overflow_aggregate_fns_ignore_nan_and_handle_all_nan_bucket() {
        // 6 values in width 8, min_slot_px 4 -> max_slots = 2, bucket_size = 3, 2 buckets:
        // bucket 0: [10.0, NaN, 20.0] -> sum=30, mean=15, last=20
        // bucket 1: [NaN, NaN, NaN]   -> Missing
        let values = vec![10.0, f64::NAN, 20.0, f64::NAN, f64::NAN, f64::NAN];
        let series = BarSeries::new(values, None).unwrap();

        let sum_b = series.compute_buckets(8.0, Overflow::aggregate(AggregateFn::Sum));
        assert_eq!(sum_b.buckets[0].value, BarBucketValue::Single(30.0));
        assert_eq!(sum_b.buckets[1].value, BarBucketValue::Missing);
        assert_eq!(sum_b.range, BarRange { min: 0.0, max: 30.0 });

        let mean_b = series.compute_buckets(8.0, Overflow::aggregate(AggregateFn::Mean));
        assert_eq!(mean_b.buckets[0].value, BarBucketValue::Single(15.0));
        assert_eq!(mean_b.buckets[1].value, BarBucketValue::Missing);
        assert_eq!(mean_b.range, BarRange { min: 0.0, max: 15.0 });

        let last_b = series.compute_buckets(8.0, Overflow::aggregate(AggregateFn::Last));
        assert_eq!(last_b.buckets[0].value, BarBucketValue::Single(20.0));
        assert_eq!(last_b.buckets[1].value, BarBucketValue::Missing);
        assert_eq!(last_b.range, BarRange { min: 0.0, max: 20.0 });

        // Hit-test bucket 0 -> Some(0), bucket 1 (all NaN) -> None
        let layout = BarSeries::compute_layout_from_buckets(
            8.0,
            40.0,
            1.0,
            &BarStyle {
                padding: Padding::zero(),
                overflow: Overflow::aggregate(AggregateFn::Sum),
                ..Default::default()
            },
            sum_b,
        );
        assert_eq!(series.hit_test_in_layout(&layout, 2.0, 20.0), Some(0));
        assert_eq!(series.hit_test_in_layout(&layout, 6.0, 20.0), None);
    }

    #[test]
    fn overflow_uses_physical_pixels_at_dpr_1_5_and_2() {
        let values: Vec<f64> = (0..500).map(|i| if i % 2 == 0 { 100.0 } else { -50.0 }).collect();
        let series = BarSeries::new(values, None).unwrap();
        let padding = Padding::all(8.0); // logical

        // Logical card 460x220:
        // DPR 1.0 -> phys_w 460, pad 16, plot_w = 444
        let l1 = series.compute_layout_at_dpr(460.0, 220.0, 1.0, &BarStyle { padding, overflow: Overflow::MinMax, ..Default::default() });
        assert_eq!(l1.plot_rect.width, 444.0);
        assert!(l1.is_bucketed && l1.total_slots == 444);

        // DPR 1.5 -> phys_w 690, pad 24, plot_w = 666 -> 500 fits in MinMax (no bucketing!)
        let l15_mm = series.compute_layout_at_dpr(690.0, 330.0, 1.5, &BarStyle { padding, overflow: Overflow::MinMax, ..Default::default() });
        assert_eq!(l15_mm.plot_rect.width, 666.0);
        assert!(!l15_mm.is_bucketed && l15_mm.total_slots == 500);

        // DPR 1.5, Aggregate min_slot_px=4 -> max_slots = floor(666/4) = 166, bucket_size = ceil(500/166) = 4, 125 buckets
        let l15_agg = series.compute_layout_at_dpr(690.0, 330.0, 1.5, &BarStyle { padding, overflow: Overflow::aggregate(AggregateFn::Mean), ..Default::default() });
        assert!(l15_agg.is_bucketed && l15_agg.total_slots == 125);
        assert!(l15_agg.slot_width >= 4.0);

        // DPR 2.0 -> phys_w 920, pad 32, plot_w = 888 -> Aggregate max_slots = 222, bucket_size = ceil(500/222) = 3, 167 buckets
        let l2_agg = series.compute_layout_at_dpr(920.0, 440.0, 2.0, &BarStyle { padding, overflow: Overflow::aggregate(AggregateFn::Sum), ..Default::default() });
        assert_eq!(l2_agg.plot_rect.width, 888.0);
        assert!(l2_agg.is_bucketed && l2_agg.total_slots == 167);
        assert!(l2_agg.slot_width >= 4.0);
    }

    #[test]
    fn hit_test_uses_padded_plot_area_and_skips_nan() {
        let series = BarSeries::new(vec![10.0, f64::NAN, 0.0, -20.0], None).unwrap();
        let style = BarStyle {
            padding: Padding::all(10.0),
            ..Default::default()
        };
        let layout = series.compute_layout(120.0, 60.0, &style);
        // plot_rect is x=10..110 (width=100, slot=25), y=10..50
        assert_eq!(series.hit_test_in_layout(&layout, 5.0, 30.0), None);
        assert_eq!(series.hit_test_in_layout(&layout, 115.0, 30.0), None);
        assert_eq!(series.hit_test_in_layout(&layout, 20.0, 5.0), None);
        assert_eq!(series.hit_test_in_layout(&layout, 20.0, 30.0), Some(0));
        assert_eq!(series.hit_test_in_layout(&layout, 45.0, 30.0), None); // NaN
        assert_eq!(series.hit_test_in_layout(&layout, 70.0, 30.0), Some(2)); // Zero stub
        assert_eq!(series.hit_test_in_layout(&layout, 95.0, 30.0), Some(3));
    }
}
