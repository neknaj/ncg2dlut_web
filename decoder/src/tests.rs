use super::*;

#[test]
fn clock_ignores_partial_pulses() {
    let pulse = [0, 1, 1, 1, 0].repeat(4);
    assert_eq!(clock(&pulse, true), [3, 2]);
    assert_eq!(clock(&pulse[0..7], false), [3, 2]);
    assert!(clock(&pulse[0..7], true).is_empty());
    assert!(clock(&[0, 1, 0, 1, 0, 1, 1, 0, 1], true).is_empty());
    assert!(clock(&[], false).is_empty());
}

#[test]
fn uart_inference_and_stop() {
    let mut data = vec![1; 4];
    for byte in b"Hello" {
        data.extend([0; 4]);
        for i in 0..8 {
            data.extend([(byte >> i) & 1; 4]);
        }
        data.extend([1; 4]);
    }
    for bit in [0, 4] {
        assert_eq!(uart(&data, bit, bit == 0), [4, 72, 101, 108, 108, 111]);
    }
    assert_eq!(uart(&data[..43], 4, false), []);
    data[42] = 0;
    assert!(uart(&data[..44], 4, false).is_empty());
    assert!(uart(&[1; 512], 0, true).is_empty());
}

#[test]
fn repeated_start_read_nack() {
    let mut samples = vec![(1, 1), (1, 0)];
    for word in [0x140, 0x142, 0x0ab] {
        if word == 0x142 {
            samples.extend([(0, 1), (1, 1), (1, 0)]);
        }
        for i in (0..9).rev() {
            let bit = ((word >> i) & 1) as u8;
            samples.extend([(0, bit), (1, bit)]);
        }
    }
    let (mut c, mut d): (Vec<u8>, Vec<u8>) = samples.into_iter().unzip();
    assert!(i2c(&c, &d, true).is_empty());
    assert_eq!(i2c(&c, &d, false), [-1, 0x140, -1, 0x142, 0xab]);
    c.extend([0, 1, 1]);
    d.extend([0, 0, 1]);
    assert_eq!(i2c(&c, &d, true), [-1, 0x140, -1, 0x142, 0xab, -2]);
}

#[test]
fn spi_modes_order_and_chip_select() {
    for mode in 0..4 {
        let idle = mode >> 1;
        let mut clk = vec![idle; 2];
        let mut data = vec![0; 2];
        for i in (0..8).rev() {
            let bit = (0x69 >> i) & 1;
            clk.extend([idle, idle ^ 1, idle ^ 1, idle]);
            data.extend(if mode & 1 == 0 {
                [bit; 4]
            } else {
                [*data.last().unwrap(), bit, bit, bit]
            });
        }
        let mut cs = vec![0; clk.len()];
        cs[0] = 1;
        cs.push(1);
        assert!(chip_select(&cs));
        assert!(!chip_select(&[1, 0, 0, 1]));
        clk.push(idle);
        data.push(0);
        assert_eq!(spi(&clk, &data, &cs, mode, false, true), [0x69]);
        assert_eq!(spi(&clk, &data, &cs, mode, true, false), [0x96]);
        assert_eq!(spi(&clk, &data, &[], mode, false, false), [0x69]);
        cs[9] = 1;
        assert!(spi(&clk, &data, &cs, mode, false, false).is_empty());
    }
}
