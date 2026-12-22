use super::*;

const U: u16 = 0xaaaa;
const R: u16 = 0xcccc;
const D: u16 = 0xf0f0;
const L: u16 = 0xff00;

fn lut(columns: [u16; 4]) -> u64 {
    let mut packed = 0;
    for row in 0..16 {
        for (d, &bits) in columns.iter().enumerate() {
            packed |= u64::from((bits >> row) & 1) << (row * 4 + d);
        }
    }
    packed
}

#[test]
fn all_truth_columns_and_row_order() {
    for column in 0..=u16::MAX {
        assert_eq!(evaluate(column, [U, R, D, L]), column);
    }
    let columns = [0x1234, 0x4ce5, 0x7acb, 0xdef0];
    let pins = [0, 1, 2, 3];
    let g = Analysis::new(1, 1, &[0], &[lut(columns)], &pins, &pins).unwrap();
    assert_eq!(g.feedback(), None);
    assert_eq!(g.delays(), [1; 4]);
    assert_eq!(g.evaluate(&[U, R, D, L]).unwrap(), columns);
    assert_eq!(g.lut(), Some(lut(columns)));
    assert!(g.evaluate(&[]).is_err());
}

#[test]
fn bidirectional_crossings_do_not_make_cycles() {
    let cross = lut([D, L, U, R]);
    let g = Analysis::new(
        2,
        1,
        &[0, 1],
        &[cross; 2],
        &[0, 3, 2, 4, 5, 6],
        &[5, 3, 2, 0, 6, 4],
    )
    .unwrap();
    assert_eq!(g.feedback(), None);
    assert_eq!(g.delays(), [2, 2, 1, 1, 1, 1]);
    assert_eq!(g.lut(), None);
    assert_eq!(
        g.evaluate(&[11, 22, 33, 44, 55, 66]).unwrap(),
        [22, 55, 11, 33, 44, 66]
    );
}

#[test]
fn branched_paths_have_different_delays() {
    let luts = [lut([L, L, 0, 0]), lut([0, L, 0, 0]), lut([0, L ^ U, 0, 0])];
    let g = Analysis::new(3, 1, &[0, 1, 2], &luts, &[3, 8], &[0, 9]).unwrap();
    assert_eq!(g.delays(), [1, 3]);
    assert_eq!(g.evaluate(&[U, R]).unwrap(), [U, U ^ R]);
}

#[test]
fn connected_and_isolated_feedback_are_distinct() {
    let a = !(U | R);
    let b = !(U | L);
    let g = Analysis::new(
        2,
        1,
        &[0, 1],
        &[lut([0, a, 0, a]), lut([0, b, 0, b])],
        &[0, 4],
        &[3, 5],
    )
    .unwrap();
    assert!(g.affects_output());
    assert_eq!(g.lut(), None);
    assert!(matches!(g.feedback(), Some(1 | 7)));
    assert!(g.delays().is_empty());
    assert!(g.evaluate(&[U, R]).is_err());

    let g = Analysis::new(
        2,
        1,
        &[0, 1],
        &[lut([0, R, U, 0]), lut([0, 0, 0, L])],
        &[0],
        &[2],
    )
    .unwrap();
    assert!(!g.affects_output());
    assert!(matches!(g.feedback(), Some(1 | 7)));
    assert_eq!(g.delays(), [1]);
    assert_eq!(g.evaluate(&[L]).unwrap(), [L]);
}

#[test]
fn open_inputs_are_grounded_before_testing_dependencies() {
    // The cell above the AND is missing. The apparent cycle cannot carry a signal.
    let g = Analysis::new(
        2,
        2,
        &[2, 3],
        &[lut([0, R & U, 0, R]), lut([0, 0, 0, L])],
        &[],
        &[11],
    )
    .unwrap();
    assert_eq!(g.feedback(), None);
    assert_eq!(g.evaluate(&[]).unwrap(), [0]);
}

#[test]
fn constant_and_empty_boards() {
    let g = Analysis::new(
        2,
        1,
        &[0, 1],
        &[lut([0, !0, 0, 0]), lut([0, L, 0, 0])],
        &[],
        &[5],
    )
    .unwrap();
    assert_eq!(g.delays(), [2]);
    assert_eq!(g.evaluate(&[]).unwrap(), [!0u16]);
    assert_eq!(g.lut(), Some(lut([0, !0, 0, 0])));
    let g = Analysis::new(8192, 8192, &[], &[], &[], &[]).unwrap();
    assert!(g.delays().is_empty());
    assert_eq!(g.feedback(), None);
}

#[test]
fn sparse_tall_column_and_long_path_do_not_need_recursion() {
    let n = 8192;
    let positions: Vec<_> = (0..n).map(|y| y * n + 4).collect();
    let g = Analysis::new(
        n,
        n,
        &positions,
        &vec![lut([0, 0, U, 0]); n as usize],
        &[4 * 4],
        &[4 * positions.last().unwrap() + 2],
    )
    .unwrap();
    assert_eq!(g.delays(), [n]);
    assert_eq!(g.evaluate(&[U]).unwrap(), [U]);
}

#[test]
fn invalid_layout_and_pins() {
    assert!(Analysis::new(0, 2, &[], &[], &[], &[]).is_err());
    assert!(Analysis::new(2, 2, &[0, 0], &[1, 1], &[], &[]).is_err());
    assert!(Analysis::new(2, 2, &[0], &[], &[], &[]).is_err());
    assert!(Analysis::new(2, 2, &[0], &[1], &[1], &[]).is_err());
    assert!(Analysis::new(2, 2, &[0], &[1], &[], &[5]).is_err());
}

#[test]
fn opposite_ends_of_a_wire_pack_to_a_single_cell() {
    let wire = lut([0, L, 0, R]);
    let g = Analysis::new(3, 1, &[0, 1, 2], &[wire; 3], &[3, 9], &[3, 9]).unwrap();
    assert_eq!(g.lut(), Some(wire));
    assert_eq!(g.delays(), [3, 3]);
    let g = Analysis::new(1, 1, &[0], &[u64::MAX], &[], &[0, 1, 2, 3]).unwrap();
    assert_eq!(g.lut(), Some(u64::MAX));
}

#[test]
fn a_cycle_without_external_pins_is_reported() {
    let luts = [lut([0, !R, 0, 0]), lut([0, 0, 0, L])];
    let g = Analysis::new(2, 1, &[0, 1], &luts, &[], &[]).unwrap();
    assert!(g.feedback().is_some());
    assert!(!g.affects_output());
    assert!(g.delays().is_empty());
    assert_eq!(g.lut(), None);
}

#[test]
fn fanout_and_reconvergence_against_synchronous_steps() {
    // Independent oracle: all 64 fixed input words of a 3x3 grid.
    // Random functions use U and L and drive R and D. Every path is
    // acyclic, even when terms cancel after splitting and rejoining.
    let mut seed = 130u32;
    let mut truth = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let mut bits = 0;
        for row in 0..16 {
            let idx = (row & 1) | ((row >> 2) & 2);
            bits |= (((seed >> (16 + idx)) & 1) << row) as u16;
        }
        bits
    };
    for _ in 0..32 {
        let luts: [u64; 9] = std::array::from_fn(|_| lut([0, truth(), truth(), 0]));
        let g = Analysis::new(
            3,
            3,
            &[0, 1, 2, 3, 4, 5, 6, 7, 8],
            &luts,
            &[0, 4, 8, 3, 15, 27],
            &[9, 21, 33, 26, 30, 34],
        )
        .unwrap();
        assert_eq!(g.feedback(), None);
        let mut state = [0u8; 9];
        for base in (0..64u32).step_by(16) {
            let expected = g
                .evaluate(&[
                    U,
                    R,
                    D,
                    L,
                    if base & 16 == 0 { 0 } else { !0 },
                    if base & 32 == 0 { 0 } else { !0 },
                ])
                .unwrap();
            for row in 0..16 {
                let word = base + row;
                for tick in 1..=6 {
                    state = std::array::from_fn(|i| {
                        let up = if i < 3 {
                            (word >> i) as u8 & 1
                        } else {
                            (state[i - 3] >> 2) & 1
                        };
                        let left = if i % 3 == 0 {
                            (word >> (3 + i / 3)) as u8 & 1
                        } else {
                            (state[i - 1] >> 1) & 1
                        };
                        (luts[i] >> (4 * (up + 8 * left))) as u8 & 15
                    });
                    for (k, i) in [2, 5, 8, 6, 7, 8].into_iter().enumerate() {
                        if tick >= g.delays[k] {
                            let dir = if k < 3 { 1 } else { 2 };
                            assert_eq!((state[i] >> dir) & 1, ((expected[k] >> row) & 1) as u8);
                        }
                    }
                }
            }
        }
    }
}
