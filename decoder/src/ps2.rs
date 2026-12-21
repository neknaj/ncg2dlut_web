//! PS/2 device-to-host input. The host samples DATA at each falling CLK
//! edge. Both signals idle HIGH, with one idle bit between bytes.
use std::collections::VecDeque;
use wasm_bindgen::prelude::*;

const QUEUE_LIMIT: usize = 512;
const EXTENDED: u16 = 0x100;

// KeyboardEvent.code denotes a physical key. These are scan code set 2
// codes, independent of the active keyboard layout.
fn scan_code(code: &str) -> Option<u16> {
    const LETTERS: [u8; 26] = [
        0x1c, 0x32, 0x21, 0x23, 0x24, 0x2b, 0x34, 0x33, 0x43, 0x3b, 0x42, 0x4b, 0x3a, 0x31, 0x44,
        0x4d, 0x15, 0x2d, 0x1b, 0x2c, 0x3c, 0x2a, 0x1d, 0x22, 0x35, 0x1a,
    ];
    const DIGITS: [u8; 10] = [0x45, 0x16, 0x1e, 0x26, 0x25, 0x2e, 0x36, 0x3d, 0x3e, 0x46];
    const PAD: [u8; 10] = [0x70, 0x69, 0x72, 0x7a, 0x6b, 0x73, 0x74, 0x6c, 0x75, 0x7d];
    match code.as_bytes() {
        [b'K', b'e', b'y', c @ b'A'..=b'Z'] => return Some(LETTERS[(c - b'A') as usize].into()),
        [b'D', b'i', b'g', b'i', b't', c @ b'0'..=b'9'] => {
            return Some(DIGITS[(c - b'0') as usize].into());
        }
        [b'N', b'u', b'm', b'p', b'a', b'd', c @ b'0'..=b'9'] => {
            return Some(PAD[(c - b'0') as usize].into());
        }
        _ => {}
    }
    Some(match code {
        "Escape" => 0x76,
        "Backquote" => 0x0e,
        "Minus" => 0x4e,
        "Equal" => 0x55,
        "Backspace" => 0x66,
        "Tab" => 0x0d,
        "BracketLeft" => 0x54,
        "BracketRight" => 0x5b,
        "Backslash" => 0x5d,
        "CapsLock" => 0x58,
        "Semicolon" => 0x4c,
        "Quote" => 0x52,
        "Enter" => 0x5a,
        "ShiftLeft" => 0x12,
        "ShiftRight" => 0x59,
        "Comma" => 0x41,
        "Period" => 0x49,
        "Slash" => 0x4a,
        "ControlLeft" => 0x14,
        "AltLeft" => 0x11,
        "Space" => 0x29,
        "AltRight" => EXTENDED | 0x11,
        "ControlRight" => EXTENDED | 0x14,
        "ArrowUp" => EXTENDED | 0x75,
        "ArrowDown" => EXTENDED | 0x72,
        "ArrowLeft" => EXTENDED | 0x6b,
        "ArrowRight" => EXTENDED | 0x74,
        "Delete" => EXTENDED | 0x71,
        "Insert" => EXTENDED | 0x70,
        "Home" => EXTENDED | 0x6c,
        "End" => EXTENDED | 0x69,
        "PageUp" => EXTENDED | 0x7d,
        "PageDown" => EXTENDED | 0x7a,
        "NumpadEnter" => EXTENDED | 0x5a,
        "NumpadDivide" => EXTENDED | 0x4a,
        "NumpadMultiply" => 0x7c,
        "NumpadSubtract" => 0x7b,
        "NumpadAdd" => 0x79,
        "NumpadDecimal" => 0x71,
        "NumLock" => 0x77,
        "ScrollLock" => 0x7e,
        "F1" => 0x05,
        "F2" => 0x06,
        "F3" => 0x04,
        "F4" => 0x0c,
        "F5" => 0x03,
        "F6" => 0x0b,
        "F7" => 0x83,
        "F8" => 0x0a,
        "F9" => 0x01,
        "F10" => 0x09,
        "F11" => 0x78,
        "F12" => 0x07,
        _ => return None,
    })
}

#[wasm_bindgen]
pub struct Ps2 {
    ticks: u32,
    queue: VecDeque<u8>,
    held: Vec<u16>,
    buttons: u8,
    word: u16,
    remaining: u32,
    phase: u32,
}

#[wasm_bindgen]
impl Ps2 {
    #[wasm_bindgen(constructor)]
    pub fn new(ticks: u32) -> Self {
        Self {
            ticks: ticks.clamp(4, 1_000_000),
            queue: VecDeque::new(),
            held: Vec::new(),
            buttons: 0,
            word: 0,
            remaining: 0,
            phase: 0,
        }
    }

    fn enqueue_key(&mut self, code: u16, down: bool) {
        if code & EXTENDED != 0 {
            self.queue.push_back(0xe0);
        }
        if !down {
            self.queue.push_back(0xf0);
        }
        self.queue.push_back(code as u8);
    }

    pub fn key(&mut self, code: &str, down: bool) -> bool {
        let Some(code) = scan_code(code) else {
            return false;
        };
        let index = self.held.iter().position(|&c| c == code);
        if down {
            // Apply backpressure to make/repeat events. Always leave room
            // to release all keys even while the simulation is stopped.
            if self.queue.len() >= QUEUE_LIMIT {
                return false;
            }
            if index.is_none() {
                self.held.push(code);
            }
        } else if let Some(i) = index {
            self.held.swap_remove(i);
        } else {
            return true;
        }
        self.enqueue_key(code, down);
        true
    }

    /// Browser button bits are left, right, middle. Y increases upwards
    /// in a PS/2 packet, so the caller reverses the screen Y displacement.
    pub fn mouse(&mut self, dx: i32, dy: i32, buttons: u8) -> bool {
        let buttons = buttons & 7;
        if dx == 0 && dy == 0 && buttons == self.buttons {
            return true;
        }
        if self.queue.len() >= QUEUE_LIMIT && !(buttons == 0 && self.buttons != 0) {
            return false;
        }
        self.buttons = buttons;
        let sign = |v: i32| u8::from(v < 0);
        let overflow = |v: i32| u8::from(!(-256..=255).contains(&v));
        self.queue.push_back(
            8 | buttons
                | (sign(dx) << 4)
                | (sign(dy) << 5)
                | (overflow(dx) << 6)
                | (overflow(dy) << 7),
        );
        self.queue.push_back(dx.clamp(-256, 255) as u8);
        self.queue.push_back(dy.clamp(-256, 255) as u8);
        true
    }

    /// Preserve the displacement even when a browser coalesces more than
    /// one packet's worth of movement into a single pointer event.
    pub fn motion(&mut self, mut dx: i32, mut dy: i32, buttons: u8) -> bool {
        let packets = |n: i32| n.unsigned_abs().div_ceil(if n < 0 { 256 } else { 255 });
        let count = packets(dx).max(packets(dy));
        if count == 0 {
            return self.mouse(0, 0, buttons);
        }
        if count as usize > QUEUE_LIMIT.saturating_sub(self.queue.len()) / 3 {
            if buttons & 7 == 0 {
                self.mouse(0, 0, 0);
            }
            return false;
        }
        for left in (1..=count as i32).rev() {
            let (x, y) = (dx / left, dy / left);
            self.mouse(x, y, buttons);
            dx -= x;
            dy -= y;
        }
        true
    }

    pub fn release(&mut self) {
        while let Some(code) = self.held.pop() {
            self.enqueue_key(code, false);
        }
        self.mouse(0, 0, 0);
    }

    pub fn pending(&self) -> usize {
        self.queue.len() + usize::from(self.remaining > 0)
    }

    // Low bit CLK, next bit DATA. Setup and hold each span at least a tick.
    pub fn drive(&mut self) -> u8 {
        if self.remaining == 0 {
            let Some(byte) = self.queue.pop_front() else {
                return 3;
            };
            let parity = (1 ^ (byte.count_ones() & 1)) as u16;
            self.word = (u16::from(byte) << 1) | (parity << 9) | (1 << 10);
            self.remaining = 12;
        }
        let data = if self.remaining == 1 {
            1
        } else {
            self.word as u8 & 1
        };
        let low = self.remaining > 1 && (self.ticks / 4..self.ticks * 3 / 4).contains(&self.phase);
        self.phase += 1;
        if self.phase == self.ticks {
            self.word >>= 1;
            self.phase = 0;
            self.remaining -= 1;
        }
        (data << 1) | u8::from(!low)
    }
}

/// Return complete device-to-host frames in chronological order. Bit 8
/// reports a parity error in manual mode; auto only reports valid packets
/// with separate bursts of 11 evenly spaced falling edges.
#[wasm_bindgen]
pub fn ps2_frames(clock: &[u8], data: &[u8], auto: bool) -> Vec<u16> {
    if clock.len() != data.len() || clock.len() < 22 {
        return Vec::new();
    }
    let falling: Vec<_> = crate::edges(clock).filter(|&i| clock[i] == 0).collect();
    let mut output = Vec::new();
    let mut offset = 0;
    while offset + 11 <= falling.len() {
        let frame = &falling[offset..offset + 11];
        let bit = frame[1] - frame[0];
        let matches = data[frame[0]] == 0
            && data[frame[10]] == 1
            && frame.windows(2).all(|w| {
                let dt = w[1] - w[0];
                if auto {
                    dt == bit
                } else {
                    dt * 2 >= bit && dt * 2 <= 3 * bit
                }
            });
        if !matches
            || (auto
                && (bit < 4
                    || (offset > 0 && frame[0] - falling[offset - 1] < bit * 2)
                    || falling
                        .get(offset + 11)
                        .is_some_and(|&next| next - frame[10] < bit * 2)
                    || frame.iter().any(|&i| data[i] != data[i - 1])))
        {
            offset += 1;
            continue;
        }
        let byte = (0..8).fold(0u8, |v, i| v | ((data[frame[i + 1]] & 1) << i));
        let bad = (byte.count_ones() + u32::from(data[frame[9]])) % 2 != 1;
        if !bad || !auto {
            output.push(u16::from(byte) | (u16::from(bad) << 8));
        }
        offset += 11;
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decode_partial_capture_and_parity() {
        let mut ps = Ps2::new(5);
        ps.key("KeyA", true);
        ps.release();
        let (clk, mut data): (Vec<_>, Vec<_>) = (0..200)
            .map(|_| {
                let pair = ps.drive();
                (pair & 1, pair >> 1)
            })
            .unzip();
        assert_eq!(ps2_frames(&clk, &data, true), [0x1c, 0xf0, 0x1c]);
        assert_eq!(ps2_frames(&clk[15..130], &data[15..130], true), [0xf0]);
        assert!(ps2_frames(&clk[..49], &data[..49], false).is_empty());
        assert!(ps2_frames(&clk, &data[1..], true).is_empty());
        data[45..50].iter_mut().for_each(|v| *v ^= 1);
        assert_eq!(ps2_frames(&clk, &data, false), [0x11c, 0xf0, 0x1c]);
        assert_eq!(ps2_frames(&clk, &data, true), [0xf0, 0x1c]);
        let continuous: Vec<_> = (0..200)
            .map(|i| u8::from(i % 5 >= 3 || i % 5 == 0))
            .collect();
        assert!(ps2_frames(&continuous, &data, true).is_empty());
    }

    fn read(device: &mut Ps2) -> Vec<u8> {
        let mut last = 3;
        let mut data = Vec::new();
        while device.pending() > 0 {
            let sample = device.drive();
            if last & 1 != 0 && sample & 1 == 0 {
                assert_eq!(sample >> 1, last >> 1);
                data.push(sample >> 1);
            }
            last = sample;
        }
        assert_eq!(device.drive(), 3);
        assert!(data.len().is_multiple_of(11));
        data.as_chunks::<11>()
            .0
            .iter()
            .map(|frame| {
                assert_eq!(frame[0], 0);
                assert_eq!(frame[10], 1);
                assert_eq!(frame[1..10].iter().sum::<u8>() % 2, 1);
                (0..8).fold(0, |n, i| n | (frame[i + 1] << i))
            })
            .collect()
    }

    #[test]
    fn make_repeat_extended_break() {
        for ticks in [4, 5, 8, 19] {
            let mut ps = Ps2::new(ticks);
            assert_eq!(ps.drive(), 3);
            assert!(!ps.key("Unidentified", true));
            assert!(ps.key("KeyA", true));
            assert!(ps.key("KeyA", true));
            assert!(ps.key("KeyA", false));
            assert!(ps.key("ArrowUp", true));
            ps.release();
            assert_eq!(
                read(&mut ps),
                [0x1c, 0x1c, 0xf0, 0x1c, 0xe0, 0x75, 0xe0, 0xf0, 0x75]
            );
        }
    }
    #[test]
    fn coordinates_buttons_and_overflow() {
        let mut ps = Ps2::new(4);
        assert!(ps.mouse(10, -4, 1));
        assert!(ps.mouse(-1, 0, 6));
        assert!(ps.mouse(256, -257, 0));
        assert!(ps.mouse(0, 0, 2));
        ps.release();
        assert_eq!(
            read(&mut ps),
            [0x29, 10, 252, 0x1e, 255, 0, 0xe8, 255, 0, 10, 0, 0, 8, 0, 0]
        );
    }

    #[test]
    fn motion_preserves_long_moves() {
        let mut tx = Ps2::new(4);
        assert!(tx.motion(510, -511, 1));
        assert_eq!(read(&mut tx), [0x29, 255, 1, 0x29, 255, 0]);
        assert!(tx.motion(-256, 256, 0));
        assert_eq!(read(&mut tx), [0x18, 128, 128, 0x18, 128, 128]);
        assert!(!tx.motion(i32::MIN, i32::MAX, 7));
        assert_eq!(tx.pending(), 0);
    }
    #[test]
    fn bounded_with_room_for_release() {
        let mut ps = Ps2::new(4);
        while ps.key("KeyX", true) {}
        ps.release();
        assert_eq!(ps.pending(), QUEUE_LIMIT + 2);
        assert!(read(&mut ps).ends_with(&[0xf0, 0x22]));
    }
}
