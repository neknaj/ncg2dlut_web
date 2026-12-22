//! Read a shared, tick-major matrix of four-bit cell outputs in pin order.
use crate::io::{Raster, SpiMonitor, Strip, Terminal, TextLcd};
use crate::speaker::Speaker;
use wasm_bindgen::prelude::*;

// Each pin selects a column (upper bits) and an output mask (low nibble).
// Unconnected pins select mask 0, so subsequent pins keep their bit positions.
fn sample_bus(
    values: &[u8],
    stride: usize,
    pins: &[u16],
    mut write: impl FnMut(u32),
) -> Result<(), String> {
    if stride == 0
        || !values.len().is_multiple_of(stride)
        || pins.len() > 32
        || pins.iter().any(|p| usize::from(p >> 4) >= stride)
    {
        return Err("Invalid I/O probe matrix".into());
    }
    for row in values.chunks_exact(stride) {
        let mut bits = 0;
        for (i, &pin) in pins.iter().enumerate() {
            let high = row[usize::from(pin >> 4)] & (pin as u8 & 15) != 0;
            bits |= u32::from(high) << i;
        }
        write(bits);
    }
    Ok(())
}

#[wasm_bindgen]
impl Terminal {
    pub fn samples(&mut self, values: &[u8], stride: usize, pins: &[u16]) -> Result<(), String> {
        sample_bus(values, stride, pins, |bits| self.sample(bits & 1 != 0))
    }
}

#[wasm_bindgen]
impl Strip {
    pub fn samples(&mut self, values: &[u8], stride: usize, pins: &[u16]) -> Result<(), String> {
        sample_bus(values, stride, pins, |bits| self.sample(bits & 1 != 0))
    }
}

#[wasm_bindgen]
impl SpiMonitor {
    pub fn samples(&mut self, values: &[u8], stride: usize, pins: &[u16]) -> Result<(), String> {
        sample_bus(values, stride, pins, |bits| self.sample(bits as u8))
    }
}

#[wasm_bindgen]
impl TextLcd {
    pub fn samples(&mut self, values: &[u8], stride: usize, pins: &[u16]) -> Result<(), String> {
        sample_bus(values, stride, pins, |bits| self.sample(bits as u8))
    }
}

#[wasm_bindgen]
impl Speaker {
    pub fn samples(&mut self, values: &[u8], stride: usize, pins: &[u16]) -> Result<(), String> {
        sample_bus(values, stride, pins, |bits| self.sample(bits as u8))
    }
}

#[wasm_bindgen]
impl Raster {
    pub fn vga_samples(
        &mut self,
        values: &[u8],
        stride: usize,
        pins: &[u16],
    ) -> Result<(), String> {
        sample_bus(values, stride, pins, |bits| self.vga(bits))
    }
}

#[wasm_bindgen]
impl Raster {
    pub fn dvi_samples(
        &mut self,
        values: &[u8],
        stride: usize,
        pins: &[u16],
    ) -> Result<(), String> {
        sample_bus(values, stride, pins, |bits| self.dvi(bits as u8))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pin_order_holes_shared_cells_and_high_bits() {
        let mut pins = [0; 27];
        pins[..5].copy_from_slice(&[0x12, 0x08, 0, 0x11, 0x12]);
        pins[26] = 0x24;
        let mut out = Vec::new();
        sample_bus(&[8, 2, 4, 0, 1, 0, 0, 0, 0], 3, &pins, |word| {
            out.push(word)
        })
        .unwrap();
        assert_eq!(out, [0b10011 | (1 << 26), 8, 0]);
    }

    #[test]
    fn invalid_layout_never_partially_updates_the_device() {
        let mut n = 0;
        let mut push = |_| n += 1;
        assert!(sample_bus(&[1], 0, &[], &mut push).is_err());
        assert!(sample_bus(&[1, 2, 3], 2, &[1], &mut push).is_err());
        assert!(sample_bus(&[1], 1, &[0x11], &mut push).is_err());
        assert!(sample_bus(&[1], 1, &[1; 33], &mut push).is_err());
        assert_eq!(n, 0);
    }
}
