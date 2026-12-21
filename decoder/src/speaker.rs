//! Ideal, full-scale-normalized resistor DAC followed by a sample-and-hold.
//! Use integer Hz or picoseconds. Integrate over the exact overlap of a circuit
//! tick and a PCM sample so that even sub-sample PWM pulses contribute.
use crate::stretch::Stretch;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Speaker {
    ticks: u64,
    rate: u64,
    phase: u64,
    sum: u64, // <= 255 * 10^12
    levels: [u8; 256],
    scale: f64,
    samples: Vec<f32>,
    output_rate: u32,
    stretch: Option<Stretch>,
}

impl Speaker {
    fn clock(ticks: u64, period: u64, output_rate: u32, bits: u8, binary: bool) -> Self {
        let output_rate = output_rate.clamp(8_000, 384_000);
        let levels = crate::dac_levels(bits, binary);
        let scale = 1.0 / (f64::from(levels[255]) * ticks as f64);
        Self {
            ticks,
            rate: period * u64::from(output_rate),
            phase: 0,
            sum: 0,
            levels,
            scale,
            samples: Vec::with_capacity(4096),
            output_rate,
            stretch: None,
        }
    }
}

#[wasm_bindgen]
impl Speaker {
    #[wasm_bindgen(constructor)]
    pub fn new(ticks: u32, rate: u32, bits: u8, binary: bool) -> Self {
        Self::clock(ticks.clamp(1, 1_000_000_000).into(), 1, rate, bits, binary)
    }

    #[wasm_bindgen(js_name = fromPeriod)]
    pub fn from_period(ps: u64, rate: u32, bits: u8, binary: bool) -> Self {
        let ps = ps.clamp(1_000, 1_000_000_000_000);
        Self::clock(1_000_000_000_000, ps, rate, bits, binary)
    }

    pub fn sample(&mut self, pins: u8) {
        let level = u64::from(self.levels[pins as usize]);
        let mut left = self.rate;
        while left != 0 {
            let dt = left.min(self.ticks - self.phase);
            self.sum += level * dt;
            left -= dt;
            self.phase += dt;
            if self.phase == self.ticks {
                self.samples.push((self.sum as f64 * self.scale) as f32);
                self.phase = 0;
                self.sum = 0;
            }
        }
    }

    pub fn take(&mut self) -> Vec<f32> {
        let output = self.samples.clone();
        self.samples.clear();
        output
    }

    /// Consume the DAC samples exactly once. Until scaling is needed,
    /// normal speed entails no overlap, lookahead or phase search.
    pub fn render(&mut self, speed: f64) -> Vec<f32> {
        if speed == 1.0 && self.stretch.is_none() {
            return self.take();
        }
        let stretch = self
            .stretch
            .get_or_insert_with(|| Stretch::new(self.output_rate));
        let output = stretch.push(&self.samples, speed);
        self.samples.clear();
        output
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_and_binary_weights() {
        for binary in [false, true] {
            let mut speaker = Speaker::new(8000, 8000, 4, binary);
            for i in 0_u8..=255 {
                speaker.sample(i);
            }
            for (i, level) in speaker.take().into_iter().enumerate() {
                let value = i & 15;
                let expected = if binary {
                    value as f32 / 15.0
                } else {
                    value.count_ones() as f32 / 4.0
                };
                assert!((level - expected).abs() < 1e-6);
            }
            assert!(speaker.take().is_empty());
        }
    }

    #[test]
    fn fractional_intervals_and_subsample_pulses() {
        let mut up = Speaker::new(8000, 12000, 1, false);
        up.sample(1);
        assert_eq!(up.take(), [1.0]);
        up.sample(0);
        assert_eq!(up.take(), [0.5, 0.0]);
        let mut down = Speaker::new(32000, 8000, 1, false);
        for v in [0, 0, 1, 0, 1, 1, 1, 0] {
            down.sample(v);
        }
        assert_eq!(down.take(), [0.25, 0.75]);
    }

    #[test]
    fn nanosecond_period_and_long_ticks() {
        let mut fast = Speaker::from_period(62_500, 48_000, 8, true);
        for _ in 0..1_000 {
            fast.sample(255);
        }
        assert_eq!(fast.take(), [1.0; 3]);
        let mut slow = Speaker::from_period(1_500_000_000, 44_100, 4, true);
        for _ in 0..100 {
            slow.sample(15);
        }
        assert_eq!(slow.take(), vec![1.0; 6615]);
    }

    #[test]
    fn clocks_do_not_drift_across_chunks() {
        for (ticks, rate) in [(8000, 44100), (52800, 48000), (1_000_000, 44100)] {
            let mut speaker = Speaker::new(ticks, rate, 8, true);
            let mut count = 0;
            for t in 1..=ticks {
                speaker.sample(255);
                if t % 317 == 0 || t == ticks {
                    let data = speaker.take();
                    assert!(data.iter().all(|&v| (v - 1.0).abs() < 1e-6));
                    count += data.len() as u64;
                    assert_eq!(count, u64::from(t) * u64::from(rate) / u64::from(ticks));
                }
            }
        }
    }
}
