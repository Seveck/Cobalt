use std::ops::Range;

use cobalt_core::model::SourceLocation;
use cobalt_core::scrubber::Redaction;

pub(crate) type PageStarts = Vec<(usize, u32)>;

pub(crate) enum Positions<'a> {
    Lines { text: &'a [u8], anchors: Vec<u32> },
    Pages(&'a [(usize, u32)]),
    Unknown,
}

const LINE_BLOCK: usize = 4096;

fn line_breaks(text: &[u8], start: usize, end: usize) -> u32 {
    text[start..end]
        .iter()
        .enumerate()
        .filter(|&(index, &byte)| {
            byte == b'\n' || (byte == b'\r' && text.get(start + index + 1) != Some(&b'\n'))
        })
        .count() as u32
}

impl<'a> Positions<'a> {
    pub(crate) fn lines(text: &'a str) -> Self {
        let text = text.as_bytes();
        let anchors = (0..=text.len() / LINE_BLOCK)
            .scan(1, |line, block| {
                let start = block * LINE_BLOCK;
                let first_line = *line;
                *line += line_breaks(text, start, (start + LINE_BLOCK).min(text.len()));
                Some(first_line)
            })
            .collect();
        Self::Lines { text, anchors }
    }

    pub(crate) fn location(
        &self,
        range: Range<usize>,
        redactions: &RedactionOffsets,
    ) -> Option<SourceLocation> {
        let start = redactions.original(range.start, false);
        let end = redactions.original(range.end.checked_sub(1)?, true);
        match self {
            Self::Lines { text, anchors } => {
                let line = |offset| {
                    let block = offset / LINE_BLOCK;
                    anchors[block] + line_breaks(text, block * LINE_BLOCK, offset)
                };
                Some(SourceLocation {
                    line_start: Some(line(start)),
                    line_end: Some(line(end)),
                    ..Default::default()
                })
            }
            Self::Pages(pages) => {
                let page = |offset| {
                    let index = pages.partition_point(|&(start, _)| start <= offset);
                    pages.get(index.checked_sub(1)?).map(|&(_, page)| page)
                };
                Some(SourceLocation {
                    page_start: Some(page(start)?),
                    page_end: Some(page(end)?),
                    ..Default::default()
                })
            }
            Self::Unknown => None,
        }
    }
}

#[derive(Default)]
pub(crate) struct RedactionOffsets(Vec<(Range<usize>, Range<usize>)>);

impl RedactionOffsets {
    pub(crate) fn new(redactions: &[Redaction]) -> Self {
        let mut original_end = 0;
        let mut clean_end = 0;
        Self(
            redactions
                .iter()
                .map(|redaction| {
                    let start = clean_end + (redaction.start - original_end);
                    clean_end = start + "[REDACTED:]".len() + redaction.kind.as_str().len();
                    original_end = redaction.end;
                    (start..clean_end, redaction.start..original_end)
                })
                .collect(),
        )
    }

    fn original(&self, offset: usize, end: bool) -> usize {
        let index = self.0.partition_point(|(clean, _)| clean.start <= offset);
        let Some((clean, original)) = index.checked_sub(1).and_then(|i| self.0.get(i)) else {
            return offset;
        };
        if offset < clean.end {
            if end {
                original.end - 1
            } else {
                original.start
            }
        } else {
            original.end + offset - clean.end
        }
    }
}
