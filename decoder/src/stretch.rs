//! Streaming waveform-similarity overlap-add for mono DAC audio.
//! The synthesis hop is fixed. Advance the analysis clock by the requested
//! speed, independently of the phase correction chosen for each overlap.
pub(super) struct Stretch {
    hop: usize,
    search: usize,
    cursor: f64,
    input: Vec<f32>,
    tail: Vec<f32>,
    fade: Vec<f32>,
}

impl Stretch {
    pub(super) fn new(rate: u32) -> Self {
        let hop = (rate as usize * 12 / 1000).max(2);
        Self {
            hop,
            search: hop / 2,
            cursor: 0.0,
            input: Vec::new(),
            tail: Vec::with_capacity(hop),
            fade: (0..hop)
                .map(|i| 0.5 - 0.5 * (std::f32::consts::PI * i as f32 / hop as f32).cos())
                .collect(),
        }
    }

    // Normalize the correlation to handle changing volume and DAC bias.
    // Coarse search samples at approximately 10 kHz, then refines the
    // phase to a single PCM sample around the most similar candidate.
    fn align(&self, center: usize) -> usize {
        let lo = center.saturating_sub(self.search);
        let hi = center + self.search;
        let stride = (self.hop / 120).max(1);
        let mut selected = center;
        for step in [stride, 1] {
            let (start, end) = if step == 1 && stride > 1 {
                (
                    selected.saturating_sub(stride).max(lo),
                    (selected + stride).min(hi),
                )
            } else {
                (lo, hi)
            };
            let count = self.hop.div_ceil(step) as f64;
            let sum = self
                .tail
                .iter()
                .step_by(step)
                .map(|&x| x as f64)
                .sum::<f64>();
            let mut best = f64::NEG_INFINITY;
            for index in (start..=end).step_by(step).chain([center, selected]) {
                let frame = &self.input[index..index + self.hop];
                let mut dot = 0.0;
                let mut total = 0.0;
                let mut power = 0.0;
                for (&a, &b) in self.tail.iter().zip(frame).step_by(step) {
                    let x = f64::from(b);
                    dot += f64::from(a) * x;
                    total += x;
                    power += x * x;
                }
                let variance = power - total * total / count;
                let score = if variance > 1e-12 {
                    (dot - sum * total / count) / variance.sqrt()
                } else {
                    0.0
                };
                if score > best + 1e-10
                    || ((best - score).abs() < 1e-10
                        && index.abs_diff(center) < selected.abs_diff(center))
                {
                    best = score;
                    selected = index;
                }
            }
            if stride == 1 {
                break;
            }
        }
        selected
    }

    pub(super) fn push(&mut self, samples: &[f32], speed: f64) -> Vec<f32> {
        let speed = if speed.is_finite() {
            speed.clamp(0.25, 2.0)
        } else {
            1.0
        };
        self.input.extend_from_slice(samples);
        let mut out = Vec::new();
        loop {
            let center = self.cursor.round() as usize;
            let first = self.tail.is_empty();
            let lookahead = if first { 0 } else { self.search };
            if center + lookahead + self.hop * 2 > self.input.len() {
                break;
            }
            let start = if first { 0 } else { self.align(center) };
            let frame = &self.input[start..start + self.hop * 2];
            let (head, tail) = frame.split_at(self.hop);
            if first {
                out.extend_from_slice(head);
            } else {
                out.extend(
                    self.tail
                        .iter()
                        .zip(head)
                        .zip(&self.fade)
                        .map(|((&a, &b), &weight)| a + weight * (b - a)),
                );
            }
            self.tail.clear();
            self.tail.extend_from_slice(tail);
            self.cursor += speed * self.hop as f64;
        }
        let used = (self.cursor.floor() as usize).saturating_sub(self.search);
        self.input.drain(..used);
        self.cursor -= used as f64;
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(rate: u32, frequency: f64) -> Vec<f32> {
        (0..rate)
            .map(|n| {
                let phase = std::f64::consts::TAU * n as f64 * frequency / rate as f64;
                (0.5 + 0.38 * phase.sin() + 0.08 * (2.0 * phase).sin()) as f32
            })
            .collect()
    }

    #[test]
    fn preserves_pitch_and_duration_in_both_directions() {
        for rate in [44100, 48000] {
            for speed in [0.25, 0.5, 0.83, 1.0, 1.5, 2.0] {
                let input = tone(rate, 440.0);
                let mut stretch = Stretch::new(rate);
                let output: Vec<f32> = input
                    .chunks(173)
                    .flat_map(|part| stretch.push(part, speed))
                    .collect();
                let seconds = output.len() as f64 / rate as f64;
                assert!((seconds * speed - 1.0).abs() < 0.032);
                assert!(output.iter().all(|&v| (0.0..=1.0).contains(&v)));
                let crossings: Vec<_> = output
                    .windows(2)
                    .enumerate()
                    .filter(|(_, pair)| pair[0] < 0.5 && pair[1] >= 0.5)
                    .map(|(i, _)| i)
                    .collect();
                let frequency = (crossings.len() - 1) as f64 * rate as f64
                    / (crossings.last().unwrap() - crossings[0]) as f64;
                assert!(
                    (frequency - 440.0).abs() < 1.0,
                    "{rate} / {speed}: {frequency}"
                );
                if speed == 1.0 {
                    assert_eq!(output, input[..output.len()]);
                }
                assert!(stretch.input.len() <= 3 * stretch.hop + 1);
            }
        }
    }

    #[test]
    fn chunk_boundaries_and_dc() {
        let input = tone(16000, 262.0);
        let all = Stretch::new(16000).push(&input, 0.7);
        let mut streaming = Stretch::new(16000);
        let parts: Vec<_> = input
            .chunks(57)
            .flat_map(|chunk| streaming.push(chunk, 0.7))
            .collect();
        assert_eq!(parts, all);
        let mut silent = Stretch::new(8000);
        for speed in [0.0, 0.25, 1.0, f64::NAN, 1.5, 2.0, 99.0] {
            let out = silent.push(&[0.75; 600], speed);
            assert!(!out.is_empty() && out.iter().all(|&x| x == 0.75));
        }
    }
}
