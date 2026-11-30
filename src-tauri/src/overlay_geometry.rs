//! Pure geometry helpers for positioning the Live Captions overlay.
//! Clamp overlay to a monitor work area, optionally anchored to a target window rect.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RectF {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl RectF {
    pub fn right(self) -> f64 {
        self.x + self.width
    }

    pub fn bottom(self) -> f64 {
        self.y + self.height
    }
}

/// Place overlay centered horizontally on `anchor`, near its bottom, then clamp into `work`.
pub fn position_overlay_bottom_center(
    work: RectF,
    anchor: Option<RectF>,
    overlay_w: f64,
    overlay_h: f64,
    margin: f64,
) -> (f64, f64) {
    let (ax, ay, aw, ah) = match anchor {
        Some(a) if a.width > 1.0 && a.height > 1.0 => (a.x, a.y, a.width, a.height),
        _ => (work.x, work.y, work.width, work.height),
    };

    let mut x = ax + ((aw - overlay_w) / 2.0);
    let mut y = ay + ah - overlay_h - margin;

    // Fallback when anchor is very short: sit just above bottom of work area.
    if y < ay {
        y = ay + ah - overlay_h - margin.max(8.0);
    }

    x = x.clamp(work.x, (work.right() - overlay_w).max(work.x));
    y = y.clamp(work.y, (work.bottom() - overlay_h).max(work.y));
    (x, y)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn work_primary() -> RectF {
        RectF {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
        }
    }

    fn work_secondary() -> RectF {
        RectF {
            x: 1920.0,
            y: 0.0,
            width: 1600.0,
            height: 900.0,
        }
    }

    #[test]
    fn secondary_monitor_anchor_stays_in_work_area() {
        let work = work_secondary();
        let anchor = RectF {
            x: 2000.0,
            y: 100.0,
            width: 800.0,
            height: 600.0,
        };
        let (x, y) = position_overlay_bottom_center(work, Some(anchor), 620.0, 128.0, 24.0);
        assert!(x >= work.x && x + 620.0 <= work.right() + 0.01);
        assert!(y >= work.y && y + 128.0 <= work.bottom() + 0.01);
        // Roughly centered on anchor
        assert!((x - (2000.0 + (800.0 - 620.0) / 2.0)).abs() < 1.0);
    }

    #[test]
    fn narrow_anchor_clamps_horizontally() {
        let work = work_primary();
        let anchor = RectF {
            x: 10.0,
            y: 200.0,
            width: 200.0,
            height: 400.0,
        };
        let (x, y) = position_overlay_bottom_center(work, Some(anchor), 620.0, 128.0, 24.0);
        assert!(x >= work.x);
        assert!(x + 620.0 <= work.right() + 0.01);
        assert!(y + 128.0 <= work.bottom() + 0.01);
        let _ = y;
    }

    #[test]
    fn invalid_anchor_falls_back_to_work_bottom_center() {
        let work = work_primary();
        let (x, y) = position_overlay_bottom_center(work, None, 620.0, 128.0, 80.0);
        assert!((x - (1920.0 - 620.0) / 2.0).abs() < 1.0);
        assert!((y - (1080.0 - 128.0 - 80.0)).abs() < 1.0);
    }
}
