use crate::padding::{Padding, PlotRect};
use std::fmt;

/// Default height (in device pixels) for a zero-value flat stub.
pub const ZERO_STUB_HEIGHT_PX: f32 = 2.0;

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

    /// Compute pixel-snapped bar rectangles in top-left device pixel coordinates,
    /// applying `style.padding` scaled by `dpr`.
    ///
    /// - If the padded plot area is empty, returns no bars (never negative sizes).
    /// - `NaN` (and non-finite) values produce no bar.
    /// - `0.0` values produce a `2px` grey stub centered on the zero baseline.
    /// - Any non-zero finite value is guaranteed at least `1.0` px of height.
    pub fn compute_layout_at_dpr(
        &self,
        width_px: f32,
        height_px: f32,
        dpr: f32,
        style: &BarStyle,
    ) -> BarSeriesLayout {
        let range = self.value_range();
        let pad = style.padding.to_physical(dpr);
        let plot_rect = pad.inset_rect(width_px, height_px);
        let n = self.values.len();

        if n == 0 || plot_rect.is_empty() {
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
                total_slots: n,
                bars: Vec::new(),
            };
        }

        let gap = if style.gap_ratio.is_finite() {
            style.gap_ratio.clamp(0.0, 0.999)
        } else {
            0.0
        };

        let slot_width = plot_rect.width / n as f32;
        let raw_bar_width = slot_width * (1.0 - gap);
        let span = range.span();
        let plot_top = plot_rect.y;
        let plot_bottom = plot_rect.bottom();
        let plot_left = plot_rect.x;
        let plot_right = plot_rect.right();

        let zero_y = (plot_top + (((range.max / span) * plot_rect.height as f64).round() as f32))
            .clamp(plot_top, plot_bottom);

        let mut bars = Vec::with_capacity(n);
        for (index, &value) in self.values.iter().enumerate() {
            if !value.is_finite() {
                continue;
            }

            let raw_x0 = plot_left + index as f32 * slot_width + slot_width * gap * 0.5;
            let max_x0 = (plot_right - 1.0).max(plot_left);
            let x0 = raw_x0.round().clamp(plot_left, max_x0);
            let x1 = (raw_x0 + raw_bar_width)
                .round()
                .max(x0 + 1.0)
                .min(plot_right);
            let width = (x1 - x0).max(if plot_rect.width >= 1.0 { 1.0 } else { 0.0 });

            let (y, height, is_zero_stub) = if value > 0.0 {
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
            };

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

        BarSeriesLayout {
            width_px,
            height_px,
            plot_rect,
            range,
            zero_y,
            slot_width,
            bar_width: raw_bar_width,
            total_slots: n,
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
    /// Returns `None` outside the plot rect or over `NaN` / non-finite slots.
    pub fn hit_test_in_layout(&self, layout: &BarSeriesLayout, px: f32, py: f32) -> Option<usize> {
        let slot = layout.hit_test_slot(px, py)?;
        let v = *self.values.get(slot)?;
        if v.is_finite() {
            Some(slot)
        } else {
            None
        }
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

        assert_eq!(layout.bars.len(), 500);
        for b in &layout.bars {
            assert!(b.width >= 1.0, "bar {} vanished horizontally", b.index);
            assert!(b.height >= 1.0, "bar {} vanished vertically", b.index);
            assert!(b.x >= layout.plot_rect.x && b.x + b.width <= layout.plot_rect.right());
            assert!(b.y >= layout.plot_rect.y && b.y + b.height <= layout.plot_rect.bottom());
            assert!(is_snapped(b.x) && is_snapped(b.y) && is_snapped(b.width) && is_snapped(b.height));
        }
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
