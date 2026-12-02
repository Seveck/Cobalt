const MAX_TITLE_CHARS: usize = 60;

pub fn document_title(path: &str) -> Option<String> {
    let mut components = path.rsplit(['/', '\\']).filter(|part| !part.is_empty());
    let file: String = components.next()?.chars().take(MAX_TITLE_CHARS).collect();
    let remaining = MAX_TITLE_CHARS.saturating_sub(file.chars().count() + 3);
    match components.next().filter(|_| remaining > 0) {
        Some(parent) => {
            let tail: String = parent.chars().take(remaining).collect();
            Some(format!("{file} · {tail}"))
        }
        None => Some(file),
    }
}

pub fn memory_title(content: &str) -> String {
    let mut fence = None;
    for line in content.lines() {
        let line = line.trim();
        if let Some(marker) = ["```", "~~~"]
            .into_iter()
            .find(|prefix| line.starts_with(prefix))
        {
            if fence.is_none() {
                fence = Some(marker);
            } else if fence == Some(marker) {
                fence = None;
            }
            continue;
        }
        if fence.is_some() {
            continue;
        }

        let line = line.trim_start_matches(['#', '>', '*', '_', '-', '+', ' ']);
        let line = line
            .split_once(". ")
            .filter(|(prefix, _)| !prefix.is_empty() && prefix.bytes().all(|c| c.is_ascii_digit()))
            .map_or(line, |(_, item)| item);
        let line = line.trim_start_matches(['`', '*', '_', ' ']);
        let line = ["[ ] ", "[x] ", "[X] "]
            .into_iter()
            .find_map(|marker| line.strip_prefix(marker))
            .unwrap_or(line);
        if line.starts_with(['{', '}', ']', '"'])
            || line.starts_with("<!--")
            || (line.starts_with('[') && !line.contains("]("))
        {
            continue;
        }
        let line = line.trim_end_matches(['`', '*', '_', '#', ' ']);
        let line = line.replace("**", "").replace("~~", "").replace('`', "");
        if line.chars().any(char::is_alphanumeric) {
            return line.chars().take(MAX_TITLE_CHARS).collect();
        }
    }
    "Memory".into()
}
