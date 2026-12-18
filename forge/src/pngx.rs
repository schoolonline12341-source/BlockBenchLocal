//! Pure-Rust PNG codec (RGBA-8 encode + 8-bit grayscale/RGB/palette/RGBA
//! decode) built on `bbtool`'s zlib inflate and CRC32 — no external crates.

use bbtool::zip_archive::{crc32, inflate_zlib};

pub const PNG_SIG: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];

#[derive(Clone, Debug)]
pub struct Image {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl Image {
    pub fn new(width: u32, height: u32) -> Self {
        Self {
            width,
            height,
            rgba: vec![0u8; (width as usize) * (height as usize) * 4],
        }
    }

    pub fn from_rgba(width: u32, height: u32, rgba: Vec<u8>) -> Result<Self, String> {
        let expect = (width as usize) * (height as usize) * 4;
        if rgba.len() != expect {
            return Err(format!(
                "rgba buffer is {} bytes, expected {expect} for {width}x{height}",
                rgba.len()
            ));
        }
        Ok(Self {
            width,
            height,
            rgba,
        })
    }

    fn idx(&self, x: u32, y: u32) -> Option<usize> {
        if x >= self.width || y >= self.height {
            return None;
        }
        Some(((y as usize) * (self.width as usize) + (x as usize)) * 4)
    }

    pub fn set_pixel(&mut self, x: u32, y: u32, rgba: [u8; 4]) {
        if let Some(i) = self.idx(x, y) {
            self.rgba[i..i + 4].copy_from_slice(&rgba);
        }
    }

    pub fn get_pixel(&self, x: u32, y: u32) -> [u8; 4] {
        match self.idx(x, y) {
            Some(i) => [self.rgba[i], self.rgba[i + 1], self.rgba[i + 2], self.rgba[i + 3]],
            None => [0, 0, 0, 0],
        }
    }

    /// Filled rectangle, clipped to bounds. Returns pixels touched.
    pub fn fill_rect(&mut self, x: i64, y: i64, w: i64, h: i64, rgba: [u8; 4]) -> u64 {
        let x0 = x.max(0) as u32;
        let y0 = y.max(0) as u32;
        let x1 = (x + w).min(i64::from(self.width)) as u32;
        let y1 = (y + h).min(i64::from(self.height)) as u32;
        let mut count = 0u64;
        for yy in y0..y1 {
            for xx in x0..x1 {
                self.set_pixel(xx, yy, rgba);
                count += 1;
            }
        }
        count
    }

    pub fn fill(&mut self, rgba: [u8; 4]) {
        for px in self.rgba.chunks_exact_mut(4) {
            px.copy_from_slice(&rgba);
        }
    }

    pub fn fill_checker(&mut self, a: [u8; 4], b: [u8; 4], cell: u32) {
        let cell = cell.max(1);
        for y in 0..self.height {
            for x in 0..self.width {
                let on = ((x / cell) + (y / cell)) % 2 == 0;
                self.set_pixel(x, y, if on { a } else { b });
            }
        }
    }
}

fn adler32(data: &[u8]) -> u32 {
    let mut s1: u32 = 1;
    let mut s2: u32 = 0;
    for &b in data {
        s1 = (s1 + u32::from(b)) % 65521;
        s2 = (s2 + s1) % 65521;
    }
    (s2 << 16) | s1
}

/// zlib stream with stored (uncompressed) deflate blocks — small, fast,
/// deterministic, and trivially portable.
fn zlib_stored(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len() + raw.len() / 65535 * 5 + 16);
    out.push(0x78);
    out.push(0x01);
    if raw.is_empty() {
        out.extend_from_slice(&[0x01, 0x00, 0x00, 0xff, 0xff]);
    } else {
        let mut remaining = raw;
        loop {
            let take = remaining.len().min(65535);
            let chunk = &remaining[..take];
            remaining = &remaining[take..];
            let final_block = remaining.is_empty();
            out.push(if final_block { 0x01 } else { 0x00 });
            let len = (take as u16).to_le_bytes();
            out.extend_from_slice(&len);
            out.extend_from_slice(&(!(take as u16)).to_le_bytes());
            out.extend_from_slice(chunk);
            if final_block {
                break;
            }
        }
    }
    out.extend_from_slice(&adler32(raw).to_be_bytes());
    out
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc_input = Vec::with_capacity(4 + data.len());
    crc_input.extend_from_slice(kind);
    crc_input.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
}

/// Encode an RGBA-8 image as a PNG byte stream.
pub fn encode(image: &Image) -> Result<Vec<u8>, String> {
    if image.width == 0 || image.height == 0 {
        return Err("cannot encode a zero-sized image".into());
    }
    let w = image.width;
    let h = image.height;
    let stride = (w as usize) * 4;

    // Filtered scanlines: filter byte 0 (None) + raw row.
    let mut raw = Vec::with_capacity((stride + 1) * h as usize);
    for y in 0..h {
        raw.push(0u8);
        let start = (y as usize) * stride;
        raw.extend_from_slice(&image.rgba[start..start + stride]);
    }

    let mut out = Vec::with_capacity(raw.len() + 128);
    out.extend_from_slice(&PNG_SIG);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.push(8); // bit depth
    ihdr.push(6); // color type RGBA
    ihdr.push(0); // compression
    ihdr.push(0); // filter method
    ihdr.push(0); // no interlace
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &zlib_stored(&raw));
    chunk(&mut out, b"IEND", &[]);
    Ok(out)
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = i32::from(a) + i32::from(b) - i32::from(c);
    let pa = (p - i32::from(a)).abs();
    let pb = (p - i32::from(b)).abs();
    let pc = (p - i32::from(c)).abs();
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

fn unfilter(raw: &[u8], width: u32, height: u32, bpp: usize) -> Result<Vec<u8>, String> {
    let stride = (width as usize) * bpp;
    let expect = (stride + 1) * height as usize;
    if raw.len() < expect {
        return Err(format!(
            "PNG data truncated: {} bytes, need {expect}",
            raw.len()
        ));
    }
    let mut out = vec![0u8; stride * height as usize];
    for y in 0..height as usize {
        let filter = raw[y * (stride + 1)];
        let src = &raw[y * (stride + 1) + 1..y * (stride + 1) + 1 + stride];
        let dst_start = y * stride;
        match filter {
            0 => out[dst_start..dst_start + stride].copy_from_slice(src),
            1 => {
                for i in 0..stride {
                    let a = if i >= bpp { out[dst_start + i - bpp] } else { 0 };
                    out[dst_start + i] = src[i].wrapping_add(a);
                }
            }
            2 => {
                if y == 0 {
                    out[dst_start..dst_start + stride].copy_from_slice(src);
                } else {
                    let up = dst_start - stride;
                    for i in 0..stride {
                        out[dst_start + i] = src[i].wrapping_add(out[up + i]);
                    }
                }
            }
            3 => {
                for i in 0..stride {
                    let a = if i >= bpp { out[dst_start + i - bpp] } else { 0 };
                    let b = if y > 0 { out[dst_start + i - stride] } else { 0 };
                    let avg = ((u16::from(a) + u16::from(b)) / 2) as u8;
                    out[dst_start + i] = src[i].wrapping_add(avg);
                }
            }
            4 => {
                for i in 0..stride {
                    let a = if i >= bpp { out[dst_start + i - bpp] } else { 0 };
                    let b = if y > 0 { out[dst_start + i - stride] } else { 0 };
                    let c = if y > 0 && i >= bpp {
                        out[dst_start + i - stride - bpp]
                    } else {
                        0
                    };
                    out[dst_start + i] = src[i].wrapping_add(paeth(a, b, c));
                }
            }
            f => return Err(format!("unsupported PNG filter method {f}")),
        }
    }
    Ok(out)
}

/// Decode an 8-bit PNG (grayscale / RGB / palette / gray+alpha / RGBA,
/// non-interlaced) into RGBA.
pub fn decode(bytes: &[u8]) -> Result<Image, String> {
    if bytes.len() < 8 || bytes[..8] != PNG_SIG {
        return Err("not a PNG file (bad signature)".into());
    }
    let mut pos = 8usize;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut bit_depth = 0u8;
    let mut color_type = 0u8;
    let mut palette: Vec<u8> = Vec::new();
    let mut trns: Vec<u8> = Vec::new();
    let mut idat: Vec<u8> = Vec::new();
    let mut saw_ihdr = false;

    while pos + 8 <= bytes.len() {
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]) as usize;
        let kind = &bytes[pos + 4..pos + 8];
        let data_start = pos + 8;
        let data_end = data_start
            .checked_add(len)
            .filter(|e| *e <= bytes.len())
            .ok_or("truncated PNG chunk")?;
        let data = &bytes[data_start..data_end];
        pos = data_end + 4; // skip CRC

        match kind {
            b"IHDR" => {
                if len < 13 {
                    return Err("bad IHDR".into());
                }
                width = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
                height = u32::from_be_bytes([data[4], data[5], data[6], data[7]]);
                bit_depth = data[8];
                color_type = data[9];
                if data[10] != 0 || data[11] != 0 {
                    return Err("unsupported PNG compression/filter method".into());
                }
                if data[12] != 0 {
                    return Err("interlaced PNGs are not supported".into());
                }
                if width == 0 || height == 0 {
                    return Err("PNG has zero size".into());
                }
                saw_ihdr = true;
            }
            b"PLTE" => palette = data.to_vec(),
            b"tRNS" => trns = data.to_vec(),
            b"IDAT" => idat.extend_from_slice(data),
            b"IEND" => break,
            _ => {}
        }
    }

    if !saw_ihdr {
        return Err("PNG missing IHDR".into());
    }
    if bit_depth != 8 {
        return Err(format!(
            "unsupported PNG bit depth {bit_depth} (only 8-bit supported)"
        ));
    }
    let bpp = match color_type {
        0 => 1usize,
        2 => 3,
        3 => 1,
        4 => 2,
        6 => 4,
        other => return Err(format!("unsupported PNG color type {other}")),
    };

    let stride = (width as usize) * bpp;
    let cap = (stride + 1) * height as usize + 64;
    let raw = inflate_zlib(&idat, cap)?;
    let pixels = unfilter(&raw, width, height, bpp)?;

    let mut rgba = vec![0u8; (width as usize) * (height as usize) * 4];
    let mut out = 0usize;
    match color_type {
        0 => {
            for &g in &pixels {
                rgba[out] = g;
                rgba[out + 1] = g;
                rgba[out + 2] = g;
                rgba[out + 3] = 255;
                out += 4;
            }
        }
        2 => {
            for px in pixels.chunks_exact(3) {
                rgba[out] = px[0];
                rgba[out + 1] = px[1];
                rgba[out + 2] = px[2];
                rgba[out + 3] = 255;
                out += 4;
            }
        }
        3 => {
            if palette.len() < 3 {
                return Err("palette PNG missing PLTE".into());
            }
            for &i in &pixels {
                let base = (i as usize) * 3;
                if base + 2 >= palette.len() {
                    return Err("palette index out of range".into());
                }
                rgba[out] = palette[base];
                rgba[out + 1] = palette[base + 1];
                rgba[out + 2] = palette[base + 2];
                rgba[out + 3] = trns.get(i as usize).copied().unwrap_or(255);
                out += 4;
            }
        }
        4 => {
            for px in pixels.chunks_exact(2) {
                rgba[out] = px[0];
                rgba[out + 1] = px[0];
                rgba[out + 2] = px[0];
                rgba[out + 3] = px[1];
                out += 4;
            }
        }
        6 => rgba.copy_from_slice(&pixels),
        _ => unreachable!(),
    }

    Image::from_rgba(width, height, rgba)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_decode_roundtrip() {
        let mut img = Image::new(9, 7);
        for y in 0..7 {
            for x in 0..9 {
                img.set_pixel(x, y, [(x * 20) as u8, (y * 30) as u8, 128, 255]);
            }
        }
        let png = encode(&img).unwrap();
        assert_eq!(&png[..8], &PNG_SIG);
        let back = decode(&png).unwrap();
        assert_eq!(back.width, 9);
        assert_eq!(back.height, 7);
        assert_eq!(back.rgba, img.rgba);
    }

    #[test]
    fn decode_rejects_garbage() {
        assert!(decode(b"not a png at all").is_err());
    }

    #[test]
    fn fill_rect_clips() {
        let mut img = Image::new(4, 4);
        let n = img.fill_rect(-1, -1, 3, 3, [1, 2, 3, 4]);
        assert_eq!(n, 4); // only (0,0) .. (1,1)
        assert_eq!(img.get_pixel(0, 0), [1, 2, 3, 4]);
        assert_eq!(img.get_pixel(2, 2), [0, 0, 0, 0]);
    }

    #[test]
    fn stored_zlib_roundtrips_through_bbtool_inflate() {
        let raw: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        let z = zlib_stored(&raw);
        let back = inflate_zlib(&z, raw.len() + 16).unwrap();
        assert_eq!(back, raw);
    }
}
