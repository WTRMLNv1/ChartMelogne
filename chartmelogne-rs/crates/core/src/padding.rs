//! Shared inset padding and padded plot rectangle utilities.

/// Logical-pixel (or physical-pixel after [`Padding::to_physical`]) inset padding.
#[derive(Debug, Clone, Copy, PartialEq, Default, serde::Serialize, serde::Deserialize)]
pub struct Padding {
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
}

impl Padding {
    /// Uniform padding on all four sides.
    #[inline]
    pub const fn all(v: f32) -> Self {
        Self {
            top: v,
            right: v,
            bottom: v,
            left: v,
        }
    }

    /// Symmetric vertical (`top`/`bottom`) and horizontal (`left`/`right`) padding.
    #[inline]
    pub const fn symmetric(vertical: f32, horizontal: f32) -> Self {
        Self {
            top: vertical,
            right: horizontal,
            bottom: vertical,
            left: horizontal,
        }
    }

    /// Zero padding on all sides (preserves default candlestick spacing).
    #[inline]
    pub const fn zero() -> Self {
        Self::all(0.0)
    }

    /// Default padding for minimal-mode line and bar charts (`8px` logical).
    #[inline]
    pub const fn minimal_default() -> Self {
        Self::all(8.0)
    }

    /// Return a copy with non-finite and negative values clamped to `0.0`.
    #[inline]
    pub fn sanitized(self) -> Self {
        let clean = |v: f32| if v.is_finite() && v > 0.0 { v } else { 0.0 };
        Self {
            top: clean(self.top),
            right: clean(self.right),
            bottom: clean(self.bottom),
            left: clean(self.left),
        }
    }

    /// Convert logical-pixel padding to device pixels at `dpr`.
    #[inline]
    pub fn to_physical(self, dpr: f32) -> Self {
        let scale = if dpr.is_finite() && dpr > 0.0 { dpr } else { 1.0 };
        let s = self.sanitized();
        Self {
            top: s.top * scale,
            right: s.right * scale,
            bottom: s.bottom * scale,
            left: s.left * scale,
        }
    }

    /// Ensure every side is at least `min_px` (e.g. half the line stroke width).
    #[inline]
    pub fn at_least(self, min_px: f32) -> Self {
        let m = if min_px.is_finite() && min_px > 0.0 {
            min_px
        } else {
            0.0
        };
        let s = self.sanitized();
        Self {
            top: s.top.max(m),
            right: s.right.max(m),
            bottom: s.bottom.max(m),
            left: s.left.max(m),
        }
    }

    /// Compute the inner plot rectangle inside `(width_px, height_px)`.
    ///
    /// If horizontal or vertical padding consumes the entire dimension,
    /// the corresponding size is clamped to `0.0` (never negative).
    #[inline]
    pub fn inset_rect(self, width_px: f32, height_px: f32) -> PlotRect {
        let s = self.sanitized();
        let w = if width_px.is_finite() && width_px > 0.0 {
            width_px
        } else {
            0.0
        };
        let h = if height_px.is_finite() && height_px > 0.0 {
            height_px
        } else {
            0.0
        };

        let inner_w = (w - s.left - s.right).max(0.0);
        let inner_h = (h - s.top - s.bottom).max(0.0);

        PlotRect {
            x: s.left.min(w),
            y: s.top.min(h),
            width: inner_w,
            height: inner_h,
        }
    }
}

/// Inner drawable plot area after applying [`Padding`] (top-left origin).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct PlotRect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl PlotRect {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.width <= 0.0 || self.height <= 0.0
    }

    #[inline]
    pub fn right(&self) -> f32 {
        self.x + self.width
    }

    #[inline]
    pub fn bottom(&self) -> f32 {
        self.y + self.height
    }

    /// True if `(px, py)` falls inside `[x, x + width) x [y, y + height)`.
    #[inline]
    pub fn contains(&self, px: f32, py: f32) -> bool {
        !self.is_empty()
            && px >= self.x
            && px < self.right()
            && py >= self.y
            && py < self.bottom()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn padding_constructors_and_inset() {
        assert_eq!(
            Padding::all(8.0),
            Padding {
                top: 8.0,
                right: 8.0,
                bottom: 8.0,
                left: 8.0
            }
        );
        assert_eq!(
            Padding::symmetric(6.0, 12.0),
            Padding {
                top: 6.0,
                right: 12.0,
                bottom: 6.0,
                left: 12.0
            }
        );
        assert_eq!(
            Padding::all(8.0).inset_rect(100.0, 50.0),
            PlotRect {
                x: 8.0,
                y: 8.0,
                width: 84.0,
                height: 34.0
            }
        );
    }

    #[test]
    fn oversized_padding_clamps_to_zero() {
        let rect = Padding::all(60.0).inset_rect(100.0, 80.0);
        assert_eq!(rect.width, 0.0);
        assert_eq!(rect.height, 0.0);
        assert!(rect.is_empty());
        assert!(!rect.contains(50.0, 40.0));
    }

    #[test]
    fn to_physical_and_at_least() {
        let p = Padding::symmetric(0.0, 4.0).to_physical(2.0).at_least(1.5);
        assert_eq!(
            p,
            Padding {
                top: 1.5,
                right: 8.0,
                bottom: 1.5,
                left: 8.0
            }
        );
    }
}
