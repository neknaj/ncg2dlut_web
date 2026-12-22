//! Local pin-level device models. Each sample is one completed circuit tick.
use std::collections::VecDeque;
use wasm_bindgen::prelude::*;

/// Measure consecutive device events in circuit ticks. A stable period
/// requires three events with two equal nonzero intervals.
#[derive(Default)]
struct Period {
    elapsed: u32,
    seen: bool,
    last: u32,
    stable: u32,
}

impl Period {
    fn tick(&mut self) {
        self.elapsed = self.elapsed.saturating_add(1);
    }

    fn mark(&mut self) {
        if self.seen {
            self.stable = if self.elapsed == self.last {
                self.elapsed
            } else {
                0
            };
            self.last = self.elapsed;
        }
        self.seen = true;
        self.elapsed = 0;
    }
}

#[wasm_bindgen]
pub struct Terminal {
    bit: u32,
    remaining: u32,
    pending: VecDeque<u8>,
    frame: u16,
    at: u8,
    last: bool,
    elapsed: u32,
    byte: u8,
    log: VecDeque<u8>,
    errors: u32,
}

#[wasm_bindgen]
impl Terminal {
    #[wasm_bindgen(constructor)]
    pub fn new(bit: u32) -> Self {
        let bit = bit.clamp(1, 1_000_000);
        Self {
            bit,
            // Begin with one idle bit. A byte queued before the first tick
            // still needs a falling edge after the circuit starts LOW.
            remaining: bit,
            pending: VecDeque::new(),
            frame: 0x200,
            at: 10,
            last: false,
            elapsed: 0,
            byte: 0,
            log: VecDeque::new(),
            errors: 0,
        }
    }
    pub fn send(&mut self, bytes: &[u8]) -> bool {
        if bytes.len() + self.pending.len() > 65536 {
            return false;
        }
        self.pending.extend(bytes);
        true
    }
    // Repeated drive() calls now hold RX high and leave the transmitter
    // unchanged until send(). Finish the initial idle bit and stop bit first.
    pub fn rx_idle(&self) -> bool {
        self.remaining == 0 && self.at == 10 && self.pending.is_empty()
    }
    pub fn drive(&mut self) -> bool {
        if self.remaining == 0 {
            if self.at == 10 {
                let Some(b) = self.pending.pop_front() else {
                    return true;
                };
                self.frame = 0x200 | ((b as u16) << 1);
                self.at = 0;
            }
            self.at += 1;
            self.remaining = self.bit;
        }
        self.remaining -= 1;
        self.frame & (1 << (self.at - 1)) != 0
    }
    pub fn sample(&mut self, high: bool) {
        if self.elapsed == 0 && self.last && !high {
            self.elapsed = 1;
            self.byte = 0;
        }
        self.last = high;
        if self.elapsed == 0 {
            return;
        }
        let t = self.elapsed - 1;
        self.elapsed += 1;
        if t % self.bit != self.bit / 2 {
            return;
        }
        match t / self.bit {
            0 if high => self.elapsed = 0,
            9 => {
                if high {
                    if self.log.len() == 8192 {
                        self.log.pop_front();
                    }
                    self.log.push_back(self.byte);
                } else {
                    self.errors = self.errors.saturating_add(1);
                }
                self.elapsed = 0;
            }
            n if n > 0 => self.byte |= (high as u8) << (n - 1),
            _ => {}
        }
    }
    pub fn take(&mut self) -> Vec<u8> {
        self.log.drain(..).collect()
    }
    pub fn errors(&self) -> u32 {
        self.errors
    }
}

#[wasm_bindgen]
pub struct SpiMonitor {
    period: Period,
    rising: bool,
    lsb: bool,
    prev: u8,
    count: u8,
    word: u16,
    data: VecDeque<u16>,
}
#[wasm_bindgen]
impl SpiMonitor {
    #[wasm_bindgen(constructor)]
    pub fn new(mode: u8, lsb: bool) -> Self {
        Self {
            period: Period::default(),
            rising: mode == 0 || mode == 3,
            lsb,
            prev: 8 | (mode >> 1),
            count: 0,
            word: 0,
            data: VecDeque::new(),
        }
    }
    // SCK, MOSI, MISO, CS (active low).
    pub fn sample(&mut self, pins: u8) {
        self.period.tick();
        let prev = self.prev;
        self.prev = pins;
        if pins & 8 != 0 {
            self.period.seen = false;
            self.period.last = 0;
            self.count = 0;
            self.word = 0;
            return;
        }
        if (prev ^ pins) & 1 == 0 || (pins & 1 != 0) != self.rising {
            return;
        }
        self.period.mark();
        let offset = if self.lsb { self.count } else { 7 - self.count };
        self.word |= (((pins as u16 >> 1) & 1) | (((pins as u16 >> 2) & 1) << 8)) << offset;
        self.count += 1;
        if self.count == 8 {
            if self.data.len() == 2048 {
                self.data.pop_front();
            }
            self.data.push_back(self.word);
            self.count = 0;
            self.word = 0;
        }
    }
    pub fn take(&mut self) -> Vec<u16> {
        self.data.drain(..).collect()
    }
    pub fn period(&self) -> u32 {
        self.period.stable
    }
}

#[wasm_bindgen]
pub struct Strip {
    period: Period,
    threshold: u32,
    reset: u32,
    high: u32,
    low: u32,
    bits: usize,
    word: u32,
    buffer: Vec<u8>,
    changed: bool,
    frame: Vec<u8>,
}
#[wasm_bindgen]
impl Strip {
    #[wasm_bindgen(constructor)]
    pub fn new(n: usize, threshold: u32, reset: u32) -> Self {
        let buffer = vec![0; 3 * n.clamp(1, 1024)];
        Self {
            period: Period::default(),
            threshold,
            reset,
            high: 0,
            low: 0,
            bits: 0,
            word: 0,
            frame: buffer.clone(),
            buffer,
            changed: false,
        }
    }
    pub fn sample(&mut self, level: bool) {
        self.period.tick();
        if level {
            // The last bit affects the exact instant at which LOW reaches
            // the reset threshold. Measure between frame starts instead.
            if self.bits == 0 && self.high == 0 {
                self.period.mark();
            }
            self.high = self.high.saturating_add(1);
            self.low = 0;
            return;
        }
        if self.high > 0 && self.bits < self.buffer.len() * 8 {
            self.word = (self.word << 1) | u32::from(self.high >= self.threshold);
            self.bits += 1;
            if self.bits.is_multiple_of(24) {
                let i = self.bits / 8;
                self.buffer[i - 3..i].copy_from_slice(&[
                    (self.word >> 8) as u8,
                    (self.word >> 16) as u8,
                    self.word as u8,
                ]);
            }
        }
        self.high = 0;
        self.low = self.low.saturating_add(1);
        if self.low == self.reset && self.bits > 0 {
            self.frame.copy_from_slice(&self.buffer);
            self.changed = true;
            self.bits = 0;
            self.word = 0;
        }
    }
    pub fn take(&mut self) -> Vec<u8> {
        if !self.changed {
            return vec![];
        }
        self.changed = false;
        self.frame.clone()
    }
    pub fn period(&self) -> u32 {
        self.period.stable
    }
}

#[wasm_bindgen]
pub struct TextLcd {
    last: u8,
    first: Option<u8>,
    pos: u8,
    ram: [u8; 128],
    dirty: bool,
    init: u8,
}
#[wasm_bindgen]
impl TextLcd {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            last: 0,
            first: None,
            pos: 0,
            ram: [32; 128],
            dirty: true,
            init: 0,
        }
    }
    // RS, E, D4..D7. Write only, two falling E edges per byte.
    pub fn sample(&mut self, pins: u8) {
        let prev = self.last;
        self.last = pins;
        if prev & 2 == 0 || pins & 2 != 0 {
            return;
        }
        let nibble = (pins >> 2) & 15;
        if pins & 1 == 0 && nibble == 3 {
            self.init = self.init.saturating_add(1);
        } else {
            if self.init >= 3 && nibble == 2 && pins & 1 == 0 {
                self.first = None;
                self.init = 0;
                return;
            }
            self.init = 0;
        }
        let Some(hi) = self.first.take() else {
            self.first = Some(nibble);
            return;
        };
        let byte = hi << 4 | nibble;
        if pins & 1 != 0 {
            let cell = &mut self.ram[self.pos as usize];
            if matches!(self.pos, 0..=15 | 64..=79) && *cell != byte {
                self.dirty = true;
            }
            *cell = byte;
            self.pos = (self.pos + 1) & 127;
        } else if byte & 128 != 0 {
            self.pos = byte & 127;
        } else if byte == 1 {
            self.dirty |= self.ram[..16] != [32; 16] || self.ram[64..80] != [32; 16];
            self.ram.fill(32);
            self.pos = 0;
        } else if byte == 2 {
            self.pos = 0;
        }
    }
    pub fn take(&mut self) -> String {
        if !self.dirty {
            return String::new();
        }
        self.dirty = false;
        let row = |i: usize| {
            self.ram[i..i + 16]
                .iter()
                .map(|&c| {
                    if (32..127).contains(&c) {
                        c as char
                    } else {
                        '·'
                    }
                })
                .collect::<String>()
        };
        format!("{}\n{}", row(0), row(64))
    }
}

#[wasm_bindgen]
pub struct Raster {
    period: Period,
    shifts: [u8; 3],
    intensities: [[u8; 256]; 3],
    width: usize,
    line_width: usize,
    issue: u8,
    invalid: u8,
    pos: usize,
    line: usize,
    frame: Vec<u8>,
    ready: Vec<u8>,
    dirty: bool,
    prev: u8,
    sync: u8,
    shift: [u16; 3],
    phase: u8,
}

const CTL: [u16; 4] = [0b1101010100, 0b0010101011, 0b0101010100, 0b1010101011];
const MAX_SIDE: usize = 8192;
const MAX_PIXELS: usize = 4096 * 2160;
fn channel(word: u16) -> u8 {
    let q = word as u8 ^ if word & 512 == 0 { 0 } else { 255 };
    q ^ (q << 1) ^ if word & 256 == 0 { 254 } else { 0 }
}

impl Default for Raster {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl Raster {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            period: Period::default(),
            shifts: [4, 5, 6],
            intensities: [crate::dac_levels(1, true).map(|v| v * 255); 3],
            width: 0,
            line_width: 0,
            issue: 1,
            invalid: 0,
            pos: 0,
            line: 0,
            frame: Vec::new(),
            ready: Vec::new(),
            dirty: false,
            prev: 0,
            sync: 3,
            shift: [0; 3],
            phase: 0,
        }
    }
    fn pixel(&mut self, color: [u8; 3]) {
        if !self.period.seen || self.invalid != 0 {
            return;
        }
        if self.pos >= MAX_SIDE || self.line >= MAX_SIDE || self.frame.len() >= MAX_PIXELS * 4 {
            self.invalid = 4;
            self.issue = 4;
            return;
        }
        self.frame
            .extend_from_slice(&[color[0], color[1], color[2], 255]);
        self.pos += 1;
    }
    fn finish_line(&mut self) {
        if self.pos == 0 || self.invalid != 0 {
            return;
        }
        if self.line == 0 {
            self.line_width = self.pos;
        } else if self.pos != self.line_width {
            self.invalid = 3;
        }
        self.pos = 0;
        self.line += 1;
    }
    // Sync edges delimit the active picture. Ignore blank lines and any
    // partial frame already in progress when a monitor is connected.
    fn blank(&mut self, sync: u8) {
        let falling = self.sync & !sync;
        if falling & 3 != 0 {
            self.finish_line();
        }
        if falling & 2 != 0 {
            self.issue = if !self.period.seen {
                2
            } else if self.invalid != 0 {
                self.invalid
            } else if self.line == 0 {
                5
            } else {
                std::mem::swap(&mut self.frame, &mut self.ready);
                self.width = self.line_width;
                self.dirty = true;
                0
            };
            self.period.mark();
            self.frame.clear();
            self.line = 0;
            self.pos = 0;
            self.invalid = 0;
        }
        self.sync = sync;
    }
    pub fn width(&self) -> usize {
        self.width
    }
    pub fn issue(&self) -> u8 {
        self.issue
    }
    // Each channel has its own full scale. The packed bus starts with four
    // control pins, followed by the selected R, G and B pins, LSB first.
    pub fn rgb(&mut self, red: u8, green: u8, blue: u8, binary: bool) {
        let widths = [red, green, blue].map(|n| n.clamp(1, 8));
        self.shifts = [4, 4 + widths[0], 4 + widths[0] + widths[1]];
        self.intensities = widths.map(|bits| {
            let codes = crate::dac_levels(bits, binary);
            let max = u16::from(codes[255]);
            codes.map(|v| ((u16::from(v) * 255 + max / 2) / max) as u8)
        });
    }
    // Negative sync, sample on rising PCLK.
    pub fn vga(&mut self, pins: u32) {
        self.period.tick();
        let edge = pins & 1 != 0 && self.prev & 1 == 0;
        self.prev = pins as u8;
        if !edge {
            return;
        }
        self.blank((pins >> 1 & 3) as u8);
        if pins & 14 == 14 {
            let rgb = std::array::from_fn(|i| {
                let code = (pins >> self.shifts[i]) as u8;
                self.intensities[i][code as usize]
            });
            self.pixel(rgb);
        }
    }
    // B, G, R serial lanes, one bit/tick, LSB first. Align on a control triplet.
    pub fn dvi(&mut self, pins: u8) {
        self.period.tick();
        for (i, s) in self.shift.iter_mut().enumerate() {
            *s = (*s >> 1) | ((((pins >> i) & 1) as u16) << 9);
        }
        if self.phase > 1 {
            self.phase -= 1;
            return;
        }
        if self.shift[1] == CTL[0]
            && self.shift[2] == CTL[0]
            && let Some(code) = CTL.iter().position(|&c| c == self.shift[0])
        {
            self.phase = 10;
            self.blank(code as u8);
            return;
        }
        if self.phase == 1 {
            self.phase = 10;
            let [b, g, r] = self.shift.map(channel);
            self.pixel([r, g, b]);
        }
    }
    pub fn take(&mut self) -> Vec<u8> {
        if !self.dirty {
            return vec![];
        }
        self.dirty = false;
        self.ready.clone()
    }
    pub fn period(&self) -> u32 {
        self.period.stable
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_intervals() {
        let mut period = Period::default();
        for (duration, expected) in [(3, 0), (9, 0), (9, 9), (8, 0), (8, 8)] {
            for _ in 0..duration {
                period.tick();
            }
            period.mark();
            assert_eq!(period.stable, expected);
        }
    }
    #[test]
    fn serial_loopback_from_reset() {
        for bit in [1, 2, 3, 4, 8] {
            let mut serial = Terminal::new(bit);
            assert!(serial.send(b"\0hello\xff"));
            for tick in 0..bit * 71 {
                let high = serial.drive();
                if tick < bit {
                    assert!(high);
                }
                serial.sample(high);
            }
            assert_eq!(serial.take(), b"\0hello\xff");
            assert_eq!(serial.errors(), 0);
        }
    }
    #[test]
    fn rx_idle_requires_the_complete_stop_bit_and_an_empty_queue() {
        for bit in [1, 2, 3, 8, 31] {
            let mut serial = Terminal::new(bit);
            for _ in 0..bit {
                assert!(!serial.rx_idle());
                assert!(serial.drive());
            }
            assert!(serial.rx_idle());
            assert!(serial.send(&[0, 255]));
            for i in 0..bit * 20 {
                assert!(!serial.rx_idle());
                let high = serial.drive();
                assert_eq!(high, i / bit == 9 || i / bit > 10);
            }
            for _ in 0..64 {
                assert!(serial.rx_idle());
                assert!(serial.drive());
            }
            assert!(serial.send(b"A"));
            assert!(!serial.rx_idle());
            assert!(!serial.drive());
        }
    }
    #[test]
    fn spi_full_duplex() {
        let mut spi = SpiMonitor::new(0, false);
        for i in (0..8).rev() {
            let d = (((0xa6 >> i) & 1) << 1) | (((0x41 >> i) & 1) << 2);
            spi.sample(d);
            spi.sample(d | 1);
        }
        assert_eq!(spi.take(), [0x41a6]);
    }
    #[test]
    fn grb_strip() {
        let mut strip = Strip::new(1, 2, 5);
        for i in (0..24).rev() {
            strip.sample(true);
            if 0x341256 & (1 << i) != 0 {
                strip.sample(true);
            }
            strip.sample(false);
        }
        assert!(strip.take().is_empty());
        for _ in 0..4 {
            strip.sample(false);
        }
        assert_eq!(strip.take(), [0x12, 0x34, 0x56]);
    }
    #[test]
    fn write_lcd() {
        let mut lcd = TextLcd::new();
        fn write(lcd: &mut TextLcd, b: u8, rs: bool) {
            for nibble in [b >> 4, b & 15] {
                let d = nibble << 2 | u8::from(rs);
                lcd.sample(d | 2);
                lcd.sample(d);
            }
        }
        let blank = "                \n                ";
        assert_eq!(lcd.take(), blank);
        write(&mut lcd, 1, false);
        write(&mut lcd, 0xc0, false);
        assert!(lcd.take().is_empty());
        write(&mut lcd, b'A', true);
        assert!(lcd.take().starts_with("                \nA"));
        write(&mut lcd, 0xc0, false);
        write(&mut lcd, b'A', true);
        write(&mut lcd, 0xd0, false);
        write(&mut lcd, b'B', true);
        assert!(lcd.take().is_empty());
        write(&mut lcd, 1, false);
        assert_eq!(lcd.take(), blank);
    }
    #[test]
    fn resistor_arrays() {
        let mut v = Raster::new();
        for width in 1..=8 {
            for binary in [true, false] {
                v.rgb(width, 8, 2, binary);
                let max = (1_u32 << width) - 1;
                for code in 0..=max {
                    let pins = 14 | (code << 4) | (0x80 << (4 + width)) | (3 << (12 + width));
                    for sample in [0, 1, pins, pins | 1, 0, 1] {
                        v.vga(sample);
                    }
                    let expected = if binary {
                        (255.0 * f64::from(code) / f64::from(max)).round()
                    } else {
                        (255.0 * f64::from(code.count_ones()) / f64::from(width)).round()
                    };
                    assert_eq!(
                        v.take(),
                        [expected as u8, if binary { 128 } else { 32 }, 255, 255]
                    );
                }
            }
        }
        v.rgb(8, 8, 8, true);
        for sample in [0, 1, 0x0abc_defe, 0x0abc_deff, 0, 1] {
            v.vga(sample);
        }
        assert_eq!(v.take(), [0xef, 0xcd, 0xab, 255]);
    }
    #[test]
    fn video() {
        let mut v = Raster::new();
        for pins in [30, 30, 0, 30, 4, 46, 0] {
            v.vga(pins);
            v.vga(pins | 1);
        }
        assert_eq!(v.take(), [255, 0, 0, 255, 0, 255, 0, 255]);
        for pins in [0, 46] {
            v.vga(pins);
            v.vga(pins | 1);
        }
        assert!(v.take().is_empty());
        for pins in [4, 30, 0] {
            v.vga(pins);
            v.vga(pins | 1);
        }
        assert_eq!(v.take(), [0, 255, 0, 255, 255, 0, 0, 255]);
        let mut d = Raster::new();
        for triplet in [
            [CTL[0]; 3],
            [CTL[3], CTL[0], CTL[0]],
            [0x100, 0x100, 0x0ff],
            [CTL[0]; 3],
        ] {
            for i in 0..10 {
                d.dvi((0..3).fold(0, |v, lane| {
                    v | ((((triplet[lane] >> i) & 1) as u8) << lane)
                }));
            }
        }
        assert_eq!(d.take(), [255, 0, 0, 255]);
    }
    #[test]
    fn detect_geometry_and_recover_from_bad_frames() {
        let mut raster = Raster::new();
        let feed = |r: &mut Raster, samples: &[u32]| {
            for &pins in samples {
                r.vga(pins);
                r.vga(pins | 1);
            }
        };
        feed(&mut raster, &[0, 0, 6, 4, 6, 30, 30, 4, 6, 30, 0]);
        assert_eq!(raster.issue(), 3);
        assert!(raster.take().is_empty());
        feed(&mut raster, &[0, 6, 30, 30, 4, 6, 30, 30, 4, 6, 4, 0]);
        assert_eq!(raster.issue(), 0);
        assert_eq!(raster.width(), 2);
        assert_eq!(raster.take().len(), 16);
        for _ in 0..=MAX_SIDE {
            feed(&mut raster, &[30]);
        }
        assert_eq!(raster.issue(), 4);
        feed(&mut raster, &[0, 30, 30, 30, 0]);
        assert_eq!(raster.width(), 3);
        assert_eq!(raster.take().len(), 12);
    }
}
