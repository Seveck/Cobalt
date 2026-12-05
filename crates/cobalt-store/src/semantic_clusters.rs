use std::cmp::Reverse;
use std::collections::HashMap;

use cobalt_core::error::{CobaltError, Result};
use cobalt_core::graph::{ClusterMember, SemanticCluster, SemanticClusters};
use cobalt_core::ids::Id;
use unicode_categories::UnicodeCategories;

use crate::SqliteStore;
use crate::db::blocking;
use crate::vector_map::{VectorRow, dot, fit_indices, xorshift};

const MAX_ITERATIONS: usize = 25;
const SEED: u64 = 0x6410_ce69_c421_b583;
const STOP_WORDS: &[&str] = &[
    "about",
    "also",
    "been",
    "being",
    "could",
    "from",
    "have",
    "into",
    "more",
    "only",
    "other",
    "should",
    "some",
    "such",
    "than",
    "that",
    "their",
    "them",
    "then",
    "there",
    "these",
    "they",
    "this",
    "those",
    "were",
    "what",
    "when",
    "where",
    "which",
    "while",
    "will",
    "with",
    "without",
    "would",
    "your",
    "aunque",
    "cada",
    "como",
    "cuando",
    "desde",
    "donde",
    "ella",
    "ellas",
    "ellos",
    "entre",
    "esta",
    "estas",
    "este",
    "estos",
    "hasta",
    "misma",
    "mismo",
    "otra",
    "otras",
    "otro",
    "otros",
    "para",
    "pero",
    "porque",
    "puede",
    "sobre",
    "también",
    "tiene",
    "toda",
    "todas",
    "todo",
    "todos",
    // Many memories are code chunks: keywords say nothing about the topic.
    "async",
    "await",
    "bool",
    "case",
    "class",
    "const",
    "default",
    "else",
    "enum",
    "export",
    "false",
    "function",
    "impl",
    "import",
    "interface",
    "null",
    "none",
    "number",
    "private",
    "protected",
    "public",
    "return",
    "self",
    "static",
    "string",
    "struct",
    "true",
    "type",
    "undefined",
    "void",
];

impl SqliteStore {
    pub(crate) async fn read_semantic_clusters(
        &self,
        branch_id: Option<Id>,
    ) -> Result<SemanticClusters> {
        let rows = self.read_vector_rows(branch_id, true).await?;
        blocking(move || cluster(rows)).await
    }
}

fn cluster(mut rows: Vec<VectorRow>) -> Result<SemanticClusters> {
    let Some(first) = rows.first() else {
        return Ok(SemanticClusters::default());
    };
    let dimensions = first.vector.len();
    for row in &mut rows {
        if dimensions == 0
            || row.vector.len() != dimensions
            || row.vector.iter().any(|v| !v.is_finite())
        {
            return Err(CobaltError::Engine(
                "invalid embedding in semantic clusters".into(),
            ));
        }
        normalize(&mut row.vector);
    }

    let n = rows.len();
    let k = ((n as f64 / 40.0).sqrt().round() as usize).clamp(4, 24);
    let k = if n < 2 * k { (n / 2).max(1) } else { k };
    let sample: Vec<&[f32]> = fit_indices(n).map(|i| rows[i].vector.as_slice()).collect();
    let centers = fit(&sample, k, dimensions);
    let mut sizes = vec![0; centers.len()];
    let assignments: Vec<_> = rows
        .iter()
        .map(|row| {
            let index = nearest(&row.vector, &centers);
            sizes[index] += 1;
            index
        })
        .collect();

    let mut terms = cluster_terms(&rows, &assignments, centers.len());
    let mut order: Vec<_> = (0..centers.len()).filter(|&i| sizes[i] > 0).collect();
    order.sort_unstable_by_key(|&i| (Reverse(sizes[i]), i));
    let mut indices = vec![0; centers.len()];
    let clusters = order
        .into_iter()
        .enumerate()
        .map(|(index, i)| {
            indices[i] = index as u32;
            SemanticCluster {
                index: index as u32,
                size: sizes[i],
                terms: std::mem::take(&mut terms[i]),
            }
        })
        .collect();
    let members = rows
        .into_iter()
        .zip(assignments)
        .map(|(row, index)| ClusterMember {
            memory_id: row.memory_id,
            cluster: indices[index],
        })
        .collect();
    Ok(SemanticClusters { clusters, members })
}

fn normalize(vector: &mut [f32]) -> bool {
    let norm = vector
        .iter()
        .map(|&v| f64::from(v).powi(2))
        .sum::<f64>()
        .sqrt();
    if norm == 0.0 {
        return false;
    }
    for v in vector {
        *v = (f64::from(*v) / norm) as f32;
    }
    true
}

fn seed_centers(sample: &[&[f32]], k: usize) -> Vec<Vec<f32>> {
    let mut seed = SEED;
    let first = (xorshift(&mut seed) % sample.len() as u64) as usize;
    let mut centers = vec![sample[first].to_vec()];
    let mut distances = vec![f64::INFINITY; sample.len()];
    let mut latest = sample[first];
    while centers.len() < k {
        for (&row, distance) in sample.iter().zip(&mut distances) {
            // Squared Euclidean distance on unit vectors is proportional to cosine distance.
            let squared = row
                .iter()
                .zip(latest)
                .map(|(&a, &b)| (f64::from(a) - f64::from(b)).powi(2))
                .sum::<f64>();
            *distance = distance.min(squared);
        }
        let total = distances.iter().sum::<f64>();
        let unit = (xorshift(&mut seed) >> 11) as f64 / (1_u64 << 53) as f64;
        let target = unit * total;
        let mut cumulative = 0.0;
        let Some(next) = distances.iter().position(|distance| {
            cumulative += distance;
            cumulative > target
        }) else {
            // Every sampled direction is already represented.
            break;
        };
        latest = sample[next];
        centers.push(latest.to_vec());
    }
    centers
}

fn nearest(vector: &[f32], centers: &[Vec<f32>]) -> usize {
    let mut best = 0;
    let mut score = f32::NEG_INFINITY;
    for (index, center) in centers.iter().enumerate() {
        let similarity = dot(vector, center);
        if similarity > score {
            best = index;
            score = similarity;
        }
    }
    best
}

fn fit(sample: &[&[f32]], k: usize, dimensions: usize) -> Vec<Vec<f32>> {
    let mut centers = seed_centers(sample, k);
    let mut sums = vec![vec![0.0; dimensions]; centers.len()];
    let mut assignments = vec![usize::MAX; sample.len()];
    for _ in 0..MAX_ITERATIONS {
        for sum in &mut sums {
            sum.fill(0.0);
        }
        let mut changed = false;
        for (&row, previous) in sample.iter().zip(&mut assignments) {
            let index = nearest(row, &centers);
            changed |= index != *previous;
            *previous = index;
            for (sum, &component) in sums[index].iter_mut().zip(row) {
                *sum += component;
            }
        }
        if !changed {
            break;
        }
        // Normalize centroids for cosine assignment. Retain a center if its sum
        // has no direction (for example, an empty cluster).
        for (center, sum) in centers.iter_mut().zip(&mut sums) {
            if normalize(sum) {
                center.copy_from_slice(sum);
            }
        }
    }
    centers
}

fn cluster_terms(rows: &[VectorRow], assignments: &[usize], k: usize) -> Vec<Vec<String>> {
    let mut frequencies = vec![HashMap::<String, usize>::new(); k];
    let mut document_frequency = HashMap::<String, usize>::new();
    for (row, &index) in rows.iter().zip(assignments) {
        let mut words = HashMap::<String, usize>::new();
        for word in row.content.split(|c: char| !c.is_letter()) {
            if word.chars().take(4).count() < 4 {
                continue;
            }
            let word: String = word
                .chars()
                .flat_map(char::to_lowercase)
                .filter(|c| c.is_letter())
                .collect();
            if !STOP_WORDS.contains(&word.as_str()) {
                *words.entry(word).or_default() += 1;
            }
        }
        for (word, count) in words {
            *document_frequency.entry(word.clone()).or_default() += 1;
            *frequencies[index].entry(word).or_default() += count;
        }
    }

    frequencies
        .into_iter()
        .map(|frequency| {
            // Length normalization is constant within a cluster and cancels in the ranking.
            let mut terms: Vec<_> = frequency
                .into_iter()
                .filter_map(|(word, count)| {
                    let documents = document_frequency[&word];
                    (documents < rows.len()).then(|| {
                        let idf = (rows.len() as f64 / documents as f64).ln();
                        (word, count as f64 * idf)
                    })
                })
                .collect();
            terms.sort_unstable_by(|(a, x), (b, y)| y.total_cmp(x).then_with(|| a.cmp(b)));
            terms.into_iter().take(3).map(|(word, _)| word).collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(content: &str) -> VectorRow {
        VectorRow {
            memory_id: cobalt_core::ids::new_id(),
            vector: vec![1.0],
            content: content.to_owned(),
        }
    }

    #[test]
    fn code_keywords_never_name_a_topic() {
        let rows = vec![
            row("export const invoice = function () { return invoice.total }"),
            row("import invoice from './invoice'; return invoice"),
            row("async function login() { const token = await session(); return token }"),
            row("public static void login(String token) { return session; }"),
        ];
        let terms = cluster_terms(&rows, &[0, 0, 1, 1], 2);
        assert_eq!(terms[0].first().map(String::as_str), Some("invoice"));
        assert!(
            terms[1]
                .iter()
                .any(|t| t == "login" || t == "token" || t == "session")
        );
        for t in terms.iter().flatten() {
            assert!(!STOP_WORDS.contains(&t.as_str()), "{t}");
        }
    }
}
