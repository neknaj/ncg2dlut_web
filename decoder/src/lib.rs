//! Decode chronological, equally spaced 0/1 samples. No wall-clock timing.
use wasm_bindgen::prelude::*;
mod batch;
mod io;
mod ps2;
mod speaker;
mod stretch;

// The monitor inputs are ideal digital pins. An equal resistor array
// sums HIGH pins, an R–2R ladder interprets the lowest pin as bit 0.
fn dac_levels(bits: u8, binary: bool) -> [u8; 256] {
    let mask = u8::MAX >> (8 - bits.clamp(1, 8));
    std::array::from_fn(|v| {
        let value = v as u8 & mask;
        if binary {
            value
        } else {
            value.count_ones() as u8
        }
    })
}

fn edges(s: &[u8]) -> impl Iterator<Item = usize> + '_ {
    (1..s.len()).filter(|&i| s[i] != s[i - 1])
}

/// Last complete high/low widths. Auto requires three identical cycles.
#[wasm_bindgen]
pub fn clock(s: &[u8], auto: bool) -> Vec<u32> {
    let mut runs = (1..s.len()).rev().filter(|&i| s[i] != s[i - 1]);
    let Some(mut end) = runs.next() else {
        return vec![];
    };
    let mut widths = [0; 2];
    for _ in 0..if auto { 6 } else { 2 } {
        let Some(start) = runs.next() else {
            return vec![];
        };
        let width = &mut widths[(s[start] & 1) as usize];
        let len = (end - start) as u32;
        end = start;
        if *width != 0 && *width != len {
            return vec![];
        }
        *width = len;
    }
    vec![widths[1], widths[0]]
}

/// UART 8N1, idle high. Return bit duration followed by complete bytes.
#[wasm_bindgen]
pub fn uart(s: &[u8], ticks: usize, auto: bool) -> Vec<u16> {
    let transitions = edges(s).collect::<Vec<_>>();
    let bit = if ticks == 0 {
        let Some(min) = transitions.windows(2).map(|w| w[1] - w[0]).min() else {
            return vec![];
        };
        min
    } else {
        ticks
    };
    if bit > s.len() / 10 {
        return vec![];
    }
    let mut result = vec![bit as u16];
    let mut next = 0;
    for start in transitions {
        if start < next || s[start] == 1 {
            continue;
        }
        let end = start + 10 * bit;
        if end > s.len() {
            break;
        }
        let sample = |i: usize| s[start + i * bit + bit / 2];
        if sample(0) != 0 || sample(9) != 1 {
            if auto && next != 0 {
                return vec![];
            }
            continue;
        }
        // Inference requires transitions on the inferred bit grid.
        if ticks == 0 && edges(&s[start..end]).any(|i| i % bit != 0) {
            if auto && next != 0 {
                return vec![];
            }
            continue;
        }
        result.push((1..=8).fold(0, |v, i| v | (sample(i) as u16) << (i - 1)));
        next = end;
    }
    if result.len() < 2 { vec![] } else { result }
}

/// START=-1, STOP=-2, otherwise (byte << 1) | NACK.
#[wasm_bindgen]
pub fn i2c(scl: &[u8], sda: &[u8], auto: bool) -> Vec<i16> {
    if scl.len() != sda.len() {
        return vec![];
    }
    let mut out = vec![];
    let (mut active, mut word, mut bits) = (false, 0, 0);
    let mut complete = 0;
    for i in 1..scl.len() {
        if scl[i - 1] == 1 && scl[i] == 1 && sda[i - 1] != sda[i] {
            // A repeated START or STOP follows the ACK and SCL rising
            // for the control condition, before another byte begins.
            if auto && active && (bits != 1 || out.last() == Some(&-1)) {
                return vec![];
            }
            if sda[i] == 0 {
                out.push(-1);
                active = true;
            } else if active {
                out.push(-2);
                active = false;
                complete = out.len();
            }
            word = 0;
            bits = 0;
        } else if active && scl[i - 1] == 0 && scl[i] == 1 {
            if auto && sda[i - 1] != sda[i] {
                return vec![];
            }
            word = (word << 1) | sda[i] as i16;
            bits += 1;
            if bits == 9 {
                out.push(word);
                word = 0;
                bits = 0;
            }
        }
    }
    if auto {
        out.truncate(complete);
    }
    if !out.iter().any(|&v| v >= 0) {
        vec![]
    } else {
        out
    }
}

/// CS candidates must contain at least 16 SCK transitions plus two idle
/// samples. Discard short pulses before testing any clock/data combinations.
#[wasm_bindgen]
pub fn chip_select(cs: &[u8]) -> bool {
    let mut start = None;
    for i in edges(cs) {
        if cs[i] == 0 {
            start = Some(i);
        } else if let Some(begin) = start {
            return i - begin >= 17;
        }
    }
    false
}

/// Decode one data lane. CS is active low, or empty for a capture aligned
/// to a word boundary. Only sample edges count, partial words end at CS high.
#[wasm_bindgen]
pub fn spi(clk: &[u8], data: &[u8], cs: &[u8], mode: u8, lsb: bool, auto: bool) -> Vec<u8> {
    if clk.len() != data.len() || (!cs.is_empty() && cs.len() != clk.len()) || mode > 3 {
        return vec![];
    }
    let idle = mode >> 1;
    let sample = idle ^ (mode & 1) ^ 1;
    let mut out = vec![];
    let (mut bits, mut byte) = (0, 0u8);
    let mut started = !auto;
    let mut complete = 0;
    for i in 1..clk.len() {
        if !cs.is_empty() {
            if cs[i] != cs[i - 1] {
                if auto && (clk[i] != idle || clk[i - 1] != idle || bits != 0) {
                    return vec![];
                }
                if cs[i] == 1 {
                    complete = out.len();
                }
                started = cs[i] == 0;
                bits = 0;
                byte = 0;
                continue;
            }
            if cs[i] == 1 {
                continue;
            }
        }
        if started && clk[i] != clk[i - 1] && clk[i] == sample {
            if auto && data[i] != data[i - 1] {
                return vec![];
            }
            byte |= data[i] << if lsb { bits } else { 7 - bits };
            bits += 1;
            if bits == 8 {
                out.push(byte);
                bits = 0;
                byte = 0;
            }
        }
    }
    if auto {
        out.truncate(complete);
    }
    out
}

#[cfg(test)]
mod tests;
