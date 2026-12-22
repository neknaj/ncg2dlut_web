//! Directional dependencies and steady outputs of a synchronous NCG2DLUT layout.
//! The simulation buffers never enter the analysis.
use wasm_bindgen::prelude::*;

// A node denotes one output, not a whole cell. Independent paths may cross
// or run in opposite directions through the same cells.
const LOW: u32 = u32::MAX;
const VISITING: u32 = u32::MAX;
const LOW_ROWS: [u16; 4] = [0x5555, 0x3333, 0x0f0f, 0x00ff];

#[derive(Clone, Default)]
struct Cell {
    source: [u32; 4],
    truth: [u16; 4],
    support: [u8; 4],
}

// Transpose the 16 nibbles of the original LUT into four truth columns.
fn column(lut: u64, direction: usize) -> u16 {
    let x = (lut >> direction) & 0x1111_1111_1111_1111;
    let x = (x | x >> 3) & 0x0303_0303_0303_0303;
    let x = (x | x >> 6) & 0x000f_000f_000f_000f;
    let x = (x | x >> 12) & 0x0000_00ff_0000_00ff;
    (x | x >> 24) as u16
}

impl Cell {
    fn new(lut: u64) -> Self {
        Self {
            source: [LOW; 4],
            truth: std::array::from_fn(|d| column(lut, d)),
            support: [0; 4],
        }
    }

    fn dependencies(&mut self) {
        for (truth, support) in self.truth.iter_mut().zip(&mut self.support) {
            // An unconnected input is always LOW. Cofactor it before
            // testing which of the remaining inputs affect this output.
            for (d, mask) in LOW_ROWS.iter().enumerate() {
                if self.source[d] == LOW {
                    *truth &= mask;
                    *truth |= *truth << (1 << d);
                }
            }
            for (d, mask) in LOW_ROWS.iter().enumerate() {
                if (*truth ^ *truth >> (1 << d)) & mask != 0 {
                    *support |= 1 << d;
                }
            }
        }
    }
}

// One bit per independent input combination. Evaluate 16 rows at once.
fn evaluate(truth: u16, values: [u16; 4]) -> u16 {
    match truth {
        0 | 0xffff => truth,
        0xaaaa => values[0],
        0xcccc => values[1],
        0xf0f0 => values[2],
        0xff00 => values[3],
        _ => {
            let mut result = 0;
            let mut rows = truth;
            while rows != 0 {
                let row = rows.trailing_zeros();
                rows &= rows - 1;
                let mut selected = u16::MAX;
                for (d, value) in values.iter().enumerate() {
                    selected &= if row & (1 << d) != 0 { *value } else { !*value };
                }
                result |= selected;
            }
            result
        }
    }
}

#[wasm_bindgen]
pub struct Analysis {
    cells: Vec<Cell>,
    input_count: usize,
    outputs: Vec<u32>,
    delays: Vec<u32>,
    order: Vec<u32>,
    feedback: Option<u32>,
    affects_output: bool,
    lut: Option<u64>,
}

// Iterative postorder traversal. At most four input arcs are pending for
// each output. The stack depth may be the entire length of a long wire.
#[derive(Default)]
struct Traversal {
    depth: Vec<u32>,
    stack: Vec<(u32, u8)>,
    order: Vec<u32>,
}

impl Traversal {
    fn visit(&mut self, cells: &[Cell], start: u32, record: bool) -> Result<(), u32> {
        if self.depth[start as usize] != 0 {
            return Ok(());
        }
        self.enter(cells, start);
        while let Some((node, remaining)) = self.stack.last_mut() {
            let index = *node as usize;
            let cell = &cells[index / 4];
            if *remaining != 0 {
                let d = remaining.trailing_zeros() as usize;
                *remaining &= *remaining - 1;
                let source = cell.source[d];
                if let Some(depth) = self.depth.get(source as usize) {
                    match *depth {
                        VISITING => return Err(source),
                        0 => self.enter(cells, source),
                        _ => {}
                    }
                }
            } else {
                let mut depth = 1;
                for (d, &source) in cell.source.iter().enumerate() {
                    if cell.support[index % 4] & (1 << d) != 0 {
                        // Boundary inputs have depth zero. A constant
                        // generator first drives its output at tick 1.
                        depth =
                            depth.max(1 + self.depth.get(source as usize).copied().unwrap_or(0));
                    }
                }
                self.depth[index] = depth;
                if record {
                    self.order.push(*node);
                }
                self.stack.pop();
            }
        }
        Ok(())
    }

    fn enter(&mut self, cells: &[Cell], node: u32) {
        self.depth[node as usize] = VISITING;
        self.stack
            .push((node, cells[node as usize / 4].support[node as usize % 4]));
    }
}

fn pin(indices: &[u32], edge: u32, width: u32, height: u32) -> Result<usize, String> {
    let pos = edge / 4;
    let boundary = match edge % 4 {
        0 => pos < width,
        1 => pos % width == width - 1,
        2 => pos / width == height - 1,
        _ => pos.is_multiple_of(width),
    };
    if boundary && let Ok(i) = indices.binary_search(&pos) {
        return Ok(4 * i + edge as usize % 4);
    }
    Err("Invalid boundary pin".into())
}

#[wasm_bindgen]
impl Analysis {
    /// Occupied cell positions are sorted, zero based, and row major.
    /// Pins use the same positions in bits 2.. and U/R/D/L in bits 0..1.
    /// The caller supplies the board's active pin order, including labels
    /// whose order need not match the direction numbers.
    #[wasm_bindgen(constructor)]
    pub fn new(
        width: u32,
        height: u32,
        indices: &[u32],
        luts: &[u64],
        inputs: &[u32],
        outputs: &[u32],
    ) -> Result<Analysis, String> {
        if !(1..=8192).contains(&width)
            || !(1..=8192).contains(&height)
            || luts.len() != indices.len()
            || luts.len() > 1_048_576
            || indices.last().is_some_and(|&i| i >= width * height)
            || indices.windows(2).any(|p| p[0] >= p[1])
        {
            return Err("Invalid cell index".into());
        }
        let mut cells: Vec<Cell> = luts.iter().copied().map(Cell::new).collect();
        let nodes = cells.len() as u32 * 4;
        let mut up = 0;
        for (i, &pos) in indices.iter().enumerate() {
            // Two monotone scans suffice even on a sparse 8192 x 8192 board.
            if !pos.is_multiple_of(width) && i > 0 && indices[i - 1] == pos - 1 {
                connect(&mut cells, i, 3, i - 1);
            }
            if pos >= width {
                while indices[up] < pos - width {
                    up += 1;
                }
                if indices[up] == pos - width {
                    connect(&mut cells, i, 0, up);
                }
            }
        }
        let pin_index = |&edge: &u32| pin(indices, edge, width, height);
        for (k, edge) in inputs.iter().map(pin_index).enumerate() {
            let index = edge?;
            cells[index / 4].source[index % 4] = nodes + k as u32;
        }
        for cell in &mut cells {
            cell.dependencies();
        }
        let outputs = outputs
            .iter()
            .map(pin_index)
            .map(|v| v.map(|i| i as u32))
            .collect::<Result<Vec<_>, _>>()?;
        let mut walk = Traversal {
            depth: vec![0; nodes as usize],
            ..Default::default()
        };
        let mut feedback = None;
        let mut affects_output = false;
        for &node in &outputs {
            if let Err(cycle) = walk.visit(&cells, node, true) {
                feedback = Some(cycle);
                affects_output = true;
                break;
            }
        }
        let mut delays = Vec::new();
        if !affects_output {
            delays.extend(outputs.iter().map(|&node| walk.depth[node as usize]));
            // Detect isolated feedback too. It cannot affect the table.
            for node in 0..nodes {
                if cells[node as usize / 4].truth[node as usize % 4] != 0
                    && let Err(cycle) = walk.visit(&cells, node, false)
                {
                    feedback = Some(cycle);
                    break;
                }
            }
        }
        let mut graph = Analysis {
            cells,
            input_count: inputs.len(),
            outputs,
            delays,
            order: walk.order,
            feedback: feedback.map(|node| indices[node as usize / 4] * 4 + node % 4),
            affects_output,
            lut: None,
        };
        graph.lut = graph.single_cell(inputs);
        Ok(graph)
    }

    /// A member of a directed cycle, encoded like a boundary pin.
    pub fn feedback(&self) -> Option<u32> {
        self.feedback
    }

    pub fn affects_output(&self) -> bool {
        self.affects_output
    }

    /// Upper bounds in ticks, in the original output pin order.
    pub fn delays(&self) -> Vec<u32> {
        self.delays.clone()
    }

    /// Same steady output on each side. The new cell has one tick of latency.
    pub fn lut(&self) -> Option<u64> {
        self.lut
    }

    /// The kth bit of each input and output holds row k of the table.
    pub fn evaluate(&self, inputs: &[u16]) -> Result<Vec<u16>, String> {
        if self.affects_output || inputs.len() != self.input_count {
            return Err("Expected a feed-forward circuit and one column per input".into());
        }
        let mut values = vec![0u16; self.cells.len() * 4];
        values.extend_from_slice(inputs);
        for &node in &self.order {
            let cell = &self.cells[node as usize / 4];
            let args = cell
                .source
                .map(|s| values.get(s as usize).copied().unwrap_or(0));
            values[node as usize] = evaluate(cell.truth[node as usize % 4], args);
        }
        Ok(self.outputs.iter().map(|&i| values[i as usize]).collect())
    }
}

impl Analysis {
    fn single_cell(&self, inputs: &[u32]) -> Option<u64> {
        fn distinct_sides(pins: &[u32]) -> bool {
            pins.len() <= 4
                && pins
                    .iter()
                    .fold(0u8, |m, p| m | (1 << (p % 4)))
                    .count_ones() as usize
                    == pins.len()
        }
        if self.affects_output
            || self.outputs.is_empty()
            || !distinct_sides(inputs)
            || !distinct_sides(&self.outputs)
        {
            return None;
        }
        // Row i of these columns is the U/R/D/L nibble i in the editor.
        let columns: Vec<_> = inputs.iter().map(|&p| !LOW_ROWS[p as usize % 4]).collect();
        let mut packed = 0;
        for (&pin, bits) in self.outputs.iter().zip(self.evaluate(&columns).ok()?) {
            for row in 0..16 {
                packed |= u64::from((bits >> row) & 1) << (4 * row + pin % 4);
            }
        }
        Some(packed)
    }
}

fn connect(cells: &mut [Cell], a: usize, d: usize, b: usize) {
    let opposite = d ^ 2;
    if cells[a].truth[d] != 0 {
        cells[b].source[opposite] = (4 * a + d) as u32;
    }
    if cells[b].truth[opposite] != 0 {
        cells[a].source[d] = (4 * b + opposite) as u32;
    }
}

#[cfg(test)]
mod tests;
