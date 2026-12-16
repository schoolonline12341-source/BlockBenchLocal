use std::collections::BTreeMap;

pub fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        crc ^= u32::from(b);
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xedb8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

pub fn write_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    let count = entries.len() as u16;

    for &(name, data) in entries {
        let name_bytes = name.as_bytes();
        let offset = out.len() as u32;
        let checksum = crc32(data);
        let size = data.len() as u32;

        // Local file header (Stored, method 0, deterministic timestamp 1980-01-01 00:00:00)
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&0u16.to_le_bytes()); // method 0 = stored
        out.extend_from_slice(&0u16.to_le_bytes()); // mod time
        out.extend_from_slice(&0x0021u16.to_le_bytes()); // mod date (1980-01-01)
        out.extend_from_slice(&checksum.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        // Central directory header
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes()); // version made by
        central.extend_from_slice(&20u16.to_le_bytes()); // version needed
        central.extend_from_slice(&0u16.to_le_bytes()); // flags
        central.extend_from_slice(&0u16.to_le_bytes()); // method 0 = stored
        central.extend_from_slice(&0u16.to_le_bytes()); // mod time
        central.extend_from_slice(&0x0021u16.to_le_bytes()); // mod date
        central.extend_from_slice(&checksum.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra len
        central.extend_from_slice(&0u16.to_le_bytes()); // comment len
        central.extend_from_slice(&0u16.to_le_bytes()); // disk start
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attr
        central.extend_from_slice(&0u32.to_le_bytes()); // external attr
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }

    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);

    // End of central directory record
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // disk number
    out.extend_from_slice(&0u16.to_le_bytes()); // disk with CD
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // comment len
    out
}

pub fn read_zip(archive: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, String> {
    if archive.len() < 22 {
        return Err("archive too small to be a valid ZIP".into());
    }
    let min_eocd = archive.len().saturating_sub(65_557);
    let mut eocd_pos = None;
    for i in (min_eocd..=archive.len() - 22).rev() {
        if read_u32_le(archive, i)? == 0x0605_4b50 {
            eocd_pos = Some(i);
            break;
        }
    }
    let eocd = eocd_pos.ok_or("missing ZIP End-of-Central-Directory signature")?;
    let total_entries = usize::from(read_u16_le(archive, eocd + 10)?);
    let cd_offset = read_u32_le(archive, eocd + 16)? as usize;

    let mut files = BTreeMap::new();
    let mut pos = cd_offset;
    for _ in 0..total_entries {
        if read_u32_le(archive, pos)? != 0x0201_4b50 {
            return Err("corrupt ZIP central directory header".into());
        }
        let method = read_u16_le(archive, pos + 10)?;
        let expected_crc = read_u32_le(archive, pos + 16)?;
        let comp_size = read_u32_le(archive, pos + 20)? as usize;
        let uncomp_size = read_u32_le(archive, pos + 24)? as usize;
        let name_len = usize::from(read_u16_le(archive, pos + 28)?);
        let extra_len = usize::from(read_u16_le(archive, pos + 30)?);
        let comment_len = usize::from(read_u16_le(archive, pos + 32)?);
        let local_offset = read_u32_le(archive, pos + 42)? as usize;

        let name_slice = archive
            .get(pos + 46..pos + 46 + name_len)
            .ok_or("truncated ZIP entry name")?;
        let name = String::from_utf8_lossy(name_slice).replace('\\', "/");
        pos += 46 + name_len + extra_len + comment_len;

        if name.ends_with('/') {
            continue;
        }

        if read_u32_le(archive, local_offset)? != 0x0403_4b50 {
            return Err(format!("missing local file header for {name}"));
        }
        let lf_name_len = usize::from(read_u16_le(archive, local_offset + 26)?);
        let lf_extra_len = usize::from(read_u16_le(archive, local_offset + 28)?);
        let data_start = local_offset + 30 + lf_name_len + lf_extra_len;
        let comp_data = archive
            .get(data_start..data_start + comp_size)
            .ok_or_else(|| format!("truncated ZIP payload for {name}"))?;

        let decoded = match method {
            0 => comp_data.to_vec(),
            8 => inflate_raw(comp_data, uncomp_size)?,
            other => {
                return Err(format!(
                    "unsupported ZIP compression method {other} in {name}"
                ))
            }
        };

        if decoded.len() != uncomp_size {
            return Err(format!(
                "ZIP size mismatch for {name}: expected {uncomp_size}, got {}",
                decoded.len()
            ));
        }
        let actual_crc = crc32(&decoded);
        if actual_crc != expected_crc {
            return Err(format!(
                "ZIP CRC-32 mismatch for {name}: expected {expected_crc:08x}, got {actual_crc:08x}"
            ));
        }
        files.insert(name, decoded);
    }

    Ok(files)
}

fn read_u16_le(buf: &[u8], offset: usize) -> Result<u16, String> {
    let slice = buf
        .get(offset..offset + 2)
        .ok_or("unexpected EOF reading u16")?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(buf: &[u8], offset: usize) -> Result<u32, String> {
    let slice = buf
        .get(offset..offset + 4)
        .ok_or("unexpected EOF reading u32")?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

// ───────────────────── Pure-Rust RFC-1951 Deflate Inflater ─────────────────────

struct BitReader<'a> {
    data: &'a [u8],
    byte_pos: usize,
    bit_pos: u8,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self {
            data,
            byte_pos: 0,
            bit_pos: 0,
        }
    }

    fn read_bit(&mut self) -> Result<u16, String> {
        let byte = *self
            .data
            .get(self.byte_pos)
            .ok_or("unexpected EOF in deflate bitstream")?;
        let bit = u16::from((byte >> self.bit_pos) & 1);
        self.bit_pos += 1;
        if self.bit_pos == 8 {
            self.bit_pos = 0;
            self.byte_pos += 1;
        }
        Ok(bit)
    }

    fn read_bits(&mut self, count: u8) -> Result<u16, String> {
        let mut val = 0u16;
        for i in 0..count {
            val |= self.read_bit()? << i;
        }
        Ok(val)
    }

    fn align_byte(&mut self) {
        if self.bit_pos != 0 {
            self.bit_pos = 0;
            self.byte_pos += 1;
        }
    }

    fn read_bytes(&mut self, len: usize) -> Result<&'a [u8], String> {
        self.align_byte();
        let slice = self
            .data
            .get(self.byte_pos..self.byte_pos + len)
            .ok_or("unexpected EOF in uncompressed deflate block")?;
        self.byte_pos += len;
        Ok(slice)
    }
}

struct HuffmanTree {
    counts: [u16; 16],
    symbols: Vec<u16>,
}

impl HuffmanTree {
    fn from_lengths(lengths: &[u8]) -> Result<Self, String> {
        let mut counts = [0u16; 16];
        for &len in lengths {
            if usize::from(len) >= counts.len() {
                return Err("Huffman code length exceeds 15".into());
            }
            if len > 0 {
                counts[usize::from(len)] += 1;
            }
        }
        let mut offsets = [0usize; 16];
        let mut total = 0usize;
        for bits in 1..16 {
            offsets[bits] = total;
            total += usize::from(counts[bits]);
        }
        let mut symbols = vec![0u16; total];
        for (sym, &len) in lengths.iter().enumerate() {
            if len > 0 {
                let idx = offsets[usize::from(len)];
                symbols[idx] = sym as u16;
                offsets[usize::from(len)] += 1;
            }
        }
        Ok(Self { counts, symbols })
    }

    fn decode(&self, reader: &mut BitReader<'_>) -> Result<u16, String> {
        let mut code = 0i32;
        let mut first = 0i32;
        let mut index = 0usize;
        for len in 1..16 {
            code |= i32::from(reader.read_bit()?);
            let count = i32::from(self.counts[len]);
            if code - count < first {
                let sym_idx = index + (code - first) as usize;
                return self
                    .symbols
                    .get(sym_idx)
                    .copied()
                    .ok_or_else(|| "invalid Huffman symbol".into());
            }
            index += count as usize;
            first = (first + count) << 1;
            code <<= 1;
        }
        Err("invalid Huffman code in deflate stream".into())
    }
}

pub fn inflate_zlib(data: &[u8], expected_cap: usize) -> Result<Vec<u8>, String> {
    if data.len() < 6 {
        return Err("zlib stream too short".into());
    }
    let cmf = data[0];
    let flg = data[1];
    if (cmf & 0x0f) != 8 {
        return Err(format!(
            "unsupported zlib compression method {}",
            cmf & 0x0f
        ));
    }
    if ((u16::from(cmf) << 8) | u16::from(flg)) % 31 != 0 {
        return Err("invalid zlib header FCHECK checksum".into());
    }
    let header_len = if (flg & 0x20) != 0 { 6 } else { 2 };
    if data.len() <= header_len {
        return Err("truncated zlib payload".into());
    }
    inflate_raw(&data[header_len..], expected_cap)
}

fn inflate_raw(data: &[u8], expected_cap: usize) -> Result<Vec<u8>, String> {
    let mut reader = BitReader::new(data);
    let mut out = Vec::with_capacity(expected_cap.min(16 * 1024 * 1024));

    loop {
        let is_final = reader.read_bit()? == 1;
        let btype = reader.read_bits(2)?;
        match btype {
            0 => {
                let hdr = reader.read_bytes(4)?;
                let len = u16::from_le_bytes([hdr[0], hdr[1]]);
                let nlen = u16::from_le_bytes([hdr[2], hdr[3]]);
                if len != !nlen {
                    return Err("corrupt stored deflate block length".into());
                }
                let raw = reader.read_bytes(usize::from(len))?;
                out.extend_from_slice(raw);
            }
            1 => {
                let mut lit_lens = vec![0u8; 288];
                lit_lens[..=143].fill(8);
                lit_lens[144..=255].fill(9);
                lit_lens[256..=279].fill(7);
                lit_lens[280..=287].fill(8);
                let dist_lens = vec![5u8; 32];
                let lit_tree = HuffmanTree::from_lengths(&lit_lens)?;
                let dist_tree = HuffmanTree::from_lengths(&dist_lens)?;
                decode_lz77(&mut reader, &lit_tree, &dist_tree, &mut out)?;
            }
            2 => {
                let hlit = usize::from(reader.read_bits(5)?) + 257;
                let hdist = usize::from(reader.read_bits(5)?) + 1;
                let hclen = usize::from(reader.read_bits(4)?) + 4;
                const ORDER: [usize; 19] = [
                    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
                ];
                let mut code_lens = [0u8; 19];
                for &slot in ORDER.iter().take(hclen) {
                    code_lens[slot] = reader.read_bits(3)? as u8;
                }
                let code_tree = HuffmanTree::from_lengths(&code_lens)?;
                let mut all_lens = Vec::with_capacity(hlit + hdist);
                while all_lens.len() < hlit + hdist {
                    let sym = code_tree.decode(&mut reader)?;
                    match sym {
                        0..=15 => all_lens.push(sym as u8),
                        16 => {
                            let prev = *all_lens
                                .last()
                                .ok_or("repeat code 16 at start of lengths")?;
                            let repeat = usize::from(reader.read_bits(2)?) + 3;
                            for _ in 0..repeat {
                                all_lens.push(prev);
                            }
                        }
                        17 => {
                            let repeat = usize::from(reader.read_bits(3)?) + 3;
                            all_lens.resize(all_lens.len() + repeat, 0);
                        }
                        18 => {
                            let repeat = usize::from(reader.read_bits(7)?) + 11;
                            all_lens.resize(all_lens.len() + repeat, 0);
                        }
                        _ => return Err("invalid code-length symbol".into()),
                    }
                }
                if all_lens.len() != hlit + hdist {
                    return Err("code-length table overrun".into());
                }
                let lit_tree = HuffmanTree::from_lengths(&all_lens[..hlit])?;
                let dist_tree = HuffmanTree::from_lengths(&all_lens[hlit..])?;
                decode_lz77(&mut reader, &lit_tree, &dist_tree, &mut out)?;
            }
            _ => return Err("invalid deflate block type 3".into()),
        }

        if is_final {
            break;
        }
    }

    Ok(out)
}

fn decode_lz77(
    reader: &mut BitReader<'_>,
    lit_tree: &HuffmanTree,
    dist_tree: &HuffmanTree,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    const LEN_BASE: [usize; 29] = [
        3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
        131, 163, 195, 227, 258,
    ];
    const LEN_EXTRA: [u8; 29] = [
        0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
    ];
    const DIST_BASE: [usize; 30] = [
        1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
        2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
    ];
    const DIST_EXTRA: [u8; 30] = [
        0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12,
        13, 13,
    ];

    loop {
        let sym = lit_tree.decode(reader)?;
        if sym < 256 {
            out.push(sym as u8);
        } else if sym == 256 {
            break;
        } else {
            let len_idx = usize::from(sym - 257);
            if len_idx >= LEN_BASE.len() {
                return Err("invalid LZ77 length symbol".into());
            }
            let length = LEN_BASE[len_idx] + usize::from(reader.read_bits(LEN_EXTRA[len_idx])?);
            let dist_sym = usize::from(dist_tree.decode(reader)?);
            if dist_sym >= DIST_BASE.len() {
                return Err("invalid LZ77 distance symbol".into());
            }
            let distance =
                DIST_BASE[dist_sym] + usize::from(reader.read_bits(DIST_EXTRA[dist_sym])?);
            if distance == 0 || distance > out.len() {
                return Err("LZ77 distance exceeds output history".into());
            }
            for _ in 0..length {
                let byte = out[out.len() - distance];
                out.push(byte);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_zip_archive() {
        let archive = write_zip(&[
            ("manifest.json", b"{\"format_version\":2}"),
            ("textures/entity/test.bin", &[1, 2, 3, 4, 5]),
        ]);
        let parsed = read_zip(&archive).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed["manifest.json"], b"{\"format_version\":2}");
        assert_eq!(parsed["textures/entity/test.bin"], vec![1, 2, 3, 4, 5]);
    }
}
