use std::fmt;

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

    /// Compute pixel-snapped bar rectangles in top-left device pixel coordinates.
    ///
    /// - `NaN` (and non-finite) values produce no bar.
    /// - `0.0` values produce a bar with height `0.0`.
    /// - Any non-zero finite value is guaranteed at least `1.0` px of height.
    pub fn compute_layout(
        &self,
        width_px: f32,
        height_px: f32,
        style: &BarStyle,
    ) -> BarSeriesLayout {
        let range = self.value_range();
        let n = self.values.len();

        if n == 0 || width_px <= 0.0 || height_px <= 0.0 {
            let span = range.span();
            let zero_y = ((range.max / span) * height_px.max(0.0) as f64).round() as f32;
            return BarSeriesLayout {
                width_px,
                height_px,
                range,
                zero_y,
                slot_width: 0.0,
                bar_width: 0.0,
                bars: Vec::new(),
            };
        }

        let gap = if style.gap_ratio.is_finite() {
            style.gap_ratio.clamp(0.0, 0.999)
        } else {
            0.0
        };

        let slot_width = width_px / n as f32;
        let raw_bar_width = slot_width * (1.0 - gap);
        let span = range.span();
        let zero_y = (((range.max / span) * height_px as f64).round() as f32).clamp(0.0, height_px);

        let mut bars = Vec::with_capacity(n);
        for (index, &value) in self.values.iter().enumerate() {
            if !value.is_finite() {
                continue;
            }

            let raw_x0 = index as f32 * slot_width + slot_width * gap * 0.5;
            let x0 = raw_x0.round();
            let x1 = (raw_x0 + raw_bar_width).round().max(x0 + 1.0);
            let width = x1 - x0;

            let (y, height) = if value > 0.0 {
                let raw_top = (((range.max - value) / span) * height_px as f64).round() as f32;
                let mut top = raw_top.clamp(0.0, zero_y);
                let mut bottom = zero_y;
                if bottom - top < 1.0 {
                    if bottom >= 1.0 {
                        top = bottom - 1.0;
                    } else {
                        top = 0.0;
                        bottom = 1.0_f32.min(height_px);
                    }
                }
                (top, bottom - top)
            } else if value < 0.0 {
                let raw_bottom = (((range.max - value) / span) * height_px as f64).round() as f32;
                let mut top = zero_y;
                let mut bottom = raw_bottom.clamp(zero_y, height_px);
                if bottom - top < 1.0 {
                    if top + 1.0 <= height_px {
                        bottom = top + 1.0;
                    } else {
                        bottom = height_px;
                        top = (height_px - 1.0).max(0.0);
                    }
                }
                (top, bottom - top)
            } else {
                (zero_y, 0.0)
            };

            bars.push(BarRect {
                index,
                value,
                x: x0,
                y,
                width,
                height,
                is_positive: value >= 0.0,
            });
        }

        BarSeriesLayout {
            width_px,
            height_px,
            range,
            zero_y,
            slot_width,
            bar_width: raw_bar_width,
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
}

/// Visual styling for a signed bar series.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BarStyle {
    pub positive: [f32; 4],
    pub negative: [f32; 4],
    pub gap_ratio: f32, // share of each slot left empty, e.g. 0.2
    pub show_zero_line: bool,
}

impl Default for BarStyle {
    fn default() -> Self {
        Self {
            positive: [0.0314, 0.600, 0.506, 1.0], // #089981
            negative: [0.937, 0.325, 0.314, 1.0],  // #ef5350
            gap_ratio: 0.2,
            show_zero_line: true,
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
}

/// Full computed layout for a [`BarSeries`] at a given pixel size.
#[derive(Debug, Clone, PartialEq)]
pub struct BarSeriesLayout {
    pub width_px: f32,
    pub height_px: f32,
    pub range: BarRange,
    pub zero_y: f32,
    pub slot_width: f32,
    pub bar_width: f32,
    pub bars: Vec<BarRect>,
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
        // Existing data remains untouched on error
        assert_eq!(series.values, vec![1.0]);
        assert_eq!(series.labels, Some(vec!["a".into()]));
    }

    #[test]
    fn empty_series() {
        let series = BarSeries::empty();
        let layout = series.compute_layout(200.0, 100.0, &BarStyle::default());
        assert_eq!(layout.range, BarRange { min: 0.0, max: 1.0 });
        assert_eq!(layout.zero_y, 100.0);
        assert!(layout.bars.is_empty());
    }

    #[test]
    fn all_zero_uses_unit_range() {
        let series = BarSeries::new(vec![0.0, 0.0, 0.0], None).unwrap();
        let layout = series.compute_layout(300.0, 100.0, &BarStyle::default());
        assert_eq!(layout.range, BarRange { min: 0.0, max: 1.0 });
        assert_eq!(layout.range.span(), 1.0);
        assert_eq!(layout.zero_y, 100.0);
        assert_eq!(layout.bars.len(), 3);
        assert!(layout.bars.iter().all(|b| b.height == 0.0));
    }

    #[test]
    fn all_positive_anchors_zero_at_bottom() {
        let series = BarSeries::new(vec![10.0, 20.0, 40.0], None).unwrap();
        let layout = series.compute_layout(300.0, 100.0, &BarStyle::default());
        assert_eq!(layout.range, BarRange { min: 0.0, max: 40.0 });
        assert_eq!(layout.zero_y, 100.0);
        assert_eq!(layout.bars.len(), 3);

        for b in &layout.bars {
            assert!(b.is_positive);
            assert!(is_snapped(b.x) && is_snapped(b.y) && is_snapped(b.width) && is_snapped(b.height));
            assert_eq!(b.y + b.height, layout.zero_y);
        }
        assert_eq!(layout.bars[0].height, 25.0);
        assert_eq!(layout.bars[1].height, 50.0);
        assert_eq!(layout.bars[2].height, 100.0);
        assert_eq!(layout.bars[2].y, 0.0);
    }

    #[test]
    fn all_negative_anchors_zero_at_top() {
        let series = BarSeries::new(vec![-5.0, -20.0], None).unwrap();
        let layout = series.compute_layout(200.0, 100.0, &BarStyle::default());
        assert_eq!(layout.range, BarRange { min: -20.0, max: 0.0 });
        assert_eq!(layout.zero_y, 0.0);
        assert_eq!(layout.bars.len(), 2);

        for b in &layout.bars {
            assert!(!b.is_positive);
            assert_eq!(b.y, layout.zero_y);
            assert!(is_snapped(b.x) && is_snapped(b.y) && is_snapped(b.width) && is_snapped(b.height));
        }
        assert_eq!(layout.bars[0].height, 25.0);
        assert_eq!(layout.bars[1].height, 100.0);
    }

    #[test]
    fn mixed_values_split_around_zero_baseline() {
        let series = BarSeries::new(vec![-50.0, 50.0, -25.0, 0.0], None).unwrap();
        let layout = series.compute_layout(400.0, 100.0, &BarStyle::default());
        assert_eq!(layout.range, BarRange { min: -50.0, max: 50.0 });
        assert_eq!(layout.zero_y, 50.0);
        assert_eq!(layout.bars.len(), 4);

        let neg = &layout.bars[0];
        assert!(!neg.is_positive);
        assert_eq!(neg.y, 50.0);
        assert_eq!(neg.height, 50.0);

        let pos = &layout.bars[1];
        assert!(pos.is_positive);
        assert_eq!(pos.y, 0.0);
        assert_eq!(pos.height, 50.0);

        let neg_half = &layout.bars[2];
        assert_eq!(neg_half.y, 50.0);
        assert_eq!(neg_half.height, 25.0);

        let zero = &layout.bars[3];
        assert_eq!(zero.height, 0.0);
    }

    #[test]
    fn single_value_positive_and_negative() {
        let style = BarStyle {
            gap_ratio: 0.2,
            ..Default::default()
        };

        let pos = BarSeries::new(vec![42.0], Some(vec!["Mon".into()])).unwrap();
        let lp = pos.compute_layout(100.0, 80.0, &style);
        assert_eq!(lp.range, BarRange { min: 0.0, max: 42.0 });
        assert_eq!(lp.bars.len(), 1);
        assert_eq!(lp.bars[0].x, 10.0);
        assert_eq!(lp.bars[0].width, 80.0);
        assert_eq!(lp.bars[0].y, 0.0);
        assert_eq!(lp.bars[0].height, 80.0);

        let neg = BarSeries::new(vec![-42.0], None).unwrap();
        let ln = neg.compute_layout(100.0, 80.0, &style);
        assert_eq!(ln.range, BarRange { min: -42.0, max: 0.0 });
        assert_eq!(ln.bars[0].y, 0.0);
        assert_eq!(ln.bars[0].height, 80.0);
    }

    #[test]
    fn nan_skipped_and_tiny_nonzero_gets_min_1px() {
        let series = BarSeries::new(vec![1000.0, f64::NAN, 0.001, -0.001], None).unwrap();
        let layout = series.compute_layout(400.0, 100.0, &BarStyle::default());
        // NaN skipped, 3 bars emitted with original slot indices
        assert_eq!(layout.bars.len(), 3);
        assert_eq!(layout.bars[0].index, 0);
        assert_eq!(layout.bars[1].index, 2);
        assert_eq!(layout.bars[2].index, 3);

        assert!(layout.bars[1].height >= 1.0);
        assert!(layout.bars[2].height >= 1.0);
        assert!(layout.bars[1].y >= 0.0 && layout.bars[1].y + layout.bars[1].height <= 100.0);
        assert!(layout.bars[2].y >= 0.0 && layout.bars[2].y + layout.bars[2].height <= 100.0);
    }
}
