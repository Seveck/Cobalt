use cobalt_core::error::{CobaltError, Result};
use cobalt_core::graph::{VectorMap, VectorPoint};
use cobalt_core::ids::Id;
use rusqlite::params;

use crate::SqliteStore;
use crate::db::{blocking, sql_error};
use crate::repositories::{branch, id};

const AXES: usize = 3;
const FIT_ROWS: usize = 4096;
const KRYLOV_DIMENSIONS: usize = 36;
const RADIUS: f64 = 100.0;

pub(crate) struct VectorRow {
    pub(crate) memory_id: Id,
    pub(crate) vector: Vec<f32>,
    pub(crate) content: String,
}

impl SqliteStore {
    pub(crate) async fn read_vector_map(&self, branch_id: Option<Id>) -> Result<VectorMap> {
        let rows = self.read_vector_rows(branch_id, false).await?;
        blocking(move || project(&rows)).await
    }

    pub(crate) async fn read_vector_rows(
        &self,
        branch_id: Option<Id>,
        include_content: bool,
    ) -> Result<Vec<VectorRow>> {
        let gate = self.engine_gate.clone().read_owned().await;
        let retrieval = self.configured_retrieval()?;
        self.db
            .read(move |conn| {
                let _gate = gate;
                let tx = conn.unchecked_transaction().map_err(sql_error)?;
                let branch_id = branch(&tx, branch_id)?.id;
                let Some(retrieval) = retrieval else {
                    return Ok(Vec::new());
                };
                let memories = tx
                    .prepare_cached(
                        "SELECT id, CASE WHEN ?2 THEN content ELSE '' END AS content
                         FROM memories WHERE branch_id = ?1
                         AND status = 'active' AND is_encrypted = 0 ORDER BY id",
                    )
                    .map_err(sql_error)?
                    .query_map(params![branch_id.to_string(), include_content], |row| {
                        Ok((id(row, "id")?, row.get("content")?))
                    })
                    .map_err(sql_error)?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(sql_error)?;
                if memories.is_empty() {
                    return Ok(Vec::new());
                }
                let ids: Vec<_> = memories.iter().map(|(id, _)| *id).collect();
                let vectors = retrieval.index.vectors(&tx, &ids)?;
                Ok(memories
                    .into_iter()
                    .zip(vectors)
                    .filter_map(|((memory_id, content), vector)| {
                        Some(VectorRow {
                            memory_id,
                            vector: vector?,
                            content,
                        })
                    })
                    .collect())
            })
            .await
    }
}

pub(crate) fn fit_indices(len: usize) -> impl Iterator<Item = usize> {
    let count = len.min(FIT_ROWS);
    let stride = len / count.max(1);
    let remainder = len % count.max(1);
    // Midpoints of equal-width buckets in the stable SQL order.
    (0..count).map(move |i| i * stride + (i * remainder + len / 2) / count)
}

fn project(rows: &[VectorRow]) -> Result<VectorMap> {
    let Some(first) = rows.first() else {
        return Ok(VectorMap {
            points: Vec::new(),
            explained_variance: 0.0,
            dimensions: 0,
        });
    };
    let dimensions = first.vector.len();
    if dimensions == 0
        || rows
            .iter()
            .any(|row| row.vector.len() != dimensions || row.vector.iter().any(|v| !v.is_finite()))
    {
        return Err(CobaltError::Engine(
            "invalid embedding in vector map".into(),
        ));
    }

    let sample: Vec<_> = fit_indices(rows.len()).map(|i| &rows[i].vector).collect();
    let mut mean = vec![0.0_f64; dimensions];
    for row in &sample {
        for (mean, &value) in mean.iter_mut().zip(row.iter()) {
            *mean += f64::from(value);
        }
    }
    for value in &mut mean {
        *value /= sample.len() as f64;
    }

    // A common scale preserves the PCA while keeping the covariance products in f32 range.
    let scale = sample
        .iter()
        .flat_map(|row| row.iter().zip(&mean))
        .map(|(&value, &mean)| (f64::from(value) - mean).abs())
        .fold(0.0_f64, f64::max);
    let (axes, explained_variance) = if scale == 0.0 {
        (std::array::from_fn(|_| vec![0.0; dimensions]), 0.0)
    } else {
        let inverse_scale = scale.recip();
        let centered: Vec<f32> = sample
            .iter()
            .flat_map(|row| row.iter().zip(&mean))
            .map(|(&value, &mean)| ((f64::from(value) - mean) * inverse_scale) as f32)
            .collect();
        principal_axes(&centered, dimensions)
    };

    let positions: Vec<_> = rows
        .iter()
        .map(|row| {
            let mut position = [0.0; AXES];
            for ((((value, mean), x), y), z) in row
                .vector
                .iter()
                .zip(&mean)
                .zip(&axes[0])
                .zip(&axes[1])
                .zip(&axes[2])
            {
                let centered = f64::from(*value) - mean;
                position[0] += centered * f64::from(*x);
                position[1] += centered * f64::from(*y);
                position[2] += centered * f64::from(*z);
            }
            position
        })
        .collect();
    let norms: Vec<_> = positions
        .iter()
        .map(|position| position.iter().map(|x| x * x).sum::<f64>().sqrt())
        .collect();
    let mut ordered = norms.clone();
    let rank = ordered.len() - ordered.len() / 50 - 1;
    let (_, percentile, _) = ordered.select_nth_unstable_by(rank, f64::total_cmp);
    let points = rows
        .iter()
        .zip(positions)
        .zip(norms)
        .map(|((row, position), norm)| {
            let denominator = percentile.max(norm);
            let mut position = if denominator == 0.0 {
                [0.0; AXES]
            } else {
                position.map(|value| (value * RADIUS / denominator) as f32)
            };
            // Rounding the scaled coordinates to f32 can move a boundary point outside.
            if position.iter().map(|&x| f64::from(x).powi(2)).sum::<f64>() > RADIUS * RADIUS {
                position = position.map(|value| value * (1.0 - f32::EPSILON));
            }
            VectorPoint {
                memory_id: row.memory_id,
                position,
            }
        })
        .collect();

    Ok(VectorMap {
        points,
        explained_variance,
        dimensions: dimensions as u32,
    })
}

pub(crate) fn xorshift(seed: &mut u64) -> u64 {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 7;
    *seed ^= *seed << 17;
    *seed
}

// Build a block Krylov basis with three deterministic starts to retain repeated
// eigenvalues. Rayleigh–Ritz diagonalization then needs only a small matrix.
fn principal_axes(centered: &[f32], dimensions: usize) -> ([Vec<f32>; AXES], f32) {
    let mut basis = Vec::with_capacity(KRYLOV_DIMENSIONS);
    let mut seed = 0x4d59_5df4_d0f3_3173_u64;
    for axis in 0..AXES.min(dimensions) {
        let mut start: Vec<f32> = if dimensions <= AXES {
            (0..dimensions).map(|i| f32::from(i == axis)).collect()
        } else {
            (0..dimensions)
                .map(|_| (xorshift(&mut seed) >> 40) as f32 / (1 << 23) as f32 - 1.0)
                .collect()
        };
        orthogonalize(&mut start, &basis, &mut [0.0; KRYLOV_DIMENSIONS]);
        if normalize(&mut start, 0.0) {
            basis.push(start);
        }
    }

    let mut covariance = [[0.0; KRYLOV_DIMENSIONS]; KRYLOV_DIMENSIONS];
    let covariance_product = covariance_kernel();
    let mut row = 0;
    while row < basis.len() {
        // Apply X transpose times X directly, without forming the full covariance.
        let mut product = vec![0.0; dimensions];
        // SAFETY: kernel selection checks the required CPU feature before dispatching.
        unsafe { covariance_product(centered, &basis[row], &mut product) };
        let threshold = dot(&product, &product).sqrt() * 1e-6;
        let mut coefficients = [0.0; KRYLOV_DIMENSIONS];
        orthogonalize(&mut product, &basis, &mut coefficients);
        for (col, &value) in coefficients[..=row].iter().enumerate() {
            covariance[row][col] = value;
            covariance[col][row] = value;
        }
        if basis.len() < dimensions.min(KRYLOV_DIMENSIONS) && normalize(&mut product, threshold) {
            basis.push(product);
        }
        row += 1;
    }

    let (variances, eigenvectors) = diagonalize(&mut covariance, basis.len());
    let mut order: Vec<_> = (0..basis.len()).collect();
    order.sort_by(|&a, &b| variances[b].total_cmp(&variances[a]));
    let total_variance: f64 = centered
        .chunks_exact(dimensions)
        .map(|sample| f64::from(dot(sample, sample)))
        .sum();
    let mut kept_variance = 0.0;
    let mut axes = std::array::from_fn(|_| vec![0.0; dimensions]);
    for (axis, index) in axes.iter_mut().zip(order) {
        let variance = variances[index];
        if variance <= total_variance * 1e-12 {
            break;
        }
        kept_variance += variance;
        for (vector, &weight) in basis.iter().zip(&eigenvectors[index]) {
            add_scaled(axis, vector, weight as f32);
        }
        // Give the largest absolute loading a positive sign, breaking ties by index.
        if axis
            .iter()
            .rev()
            .max_by(|a, b| a.abs().total_cmp(&b.abs()))
            .is_some_and(|loading| loading.is_sign_negative())
        {
            for value in axis {
                *value = -*value;
            }
        }
    }
    (
        axes,
        (kept_variance / total_variance).clamp(0.0, 1.0) as f32,
    )
}

type CovarianceKernel = unsafe fn(&[f32], &[f32], &mut [f32]);

fn covariance_kernel() -> CovarianceKernel {
    #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
    if std::arch::is_x86_feature_detected!("avx") {
        return covariance_product_avx;
    }
    covariance_product
}

#[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
#[target_feature(enable = "avx")]
fn covariance_product_avx(centered: &[f32], axis: &[f32], product: &mut [f32]) {
    covariance_product(centered, axis, product);
}

#[inline(always)]
fn covariance_product(centered: &[f32], axis: &[f32], product: &mut [f32]) {
    for sample in centered.chunks_exact(axis.len()) {
        add_scaled(product, sample, dot(sample, axis));
    }
}

#[inline(always)]
pub(crate) fn dot(a: &[f32], b: &[f32]) -> f32 {
    // Independent accumulators allow vectorization without reassociating floating-point sums.
    let (a_chunks, a_tail) = a.as_chunks::<8>();
    let (b_chunks, b_tail) = b.as_chunks::<8>();
    let mut sums = [0.0; 8];
    for (a, b) in a_chunks.iter().zip(b_chunks) {
        for i in 0..8 {
            sums[i] += a[i] * b[i];
        }
    }
    sums.into_iter().sum::<f32>() + a_tail.iter().zip(b_tail).map(|(a, b)| a * b).sum::<f32>()
}

#[inline(always)]
fn add_scaled(target: &mut [f32], source: &[f32], scale: f32) {
    for (target, source) in target.iter_mut().zip(source) {
        *target += source * scale;
    }
}

fn orthogonalize(
    vector: &mut [f32],
    basis: &[Vec<f32>],
    coefficients: &mut [f64; KRYLOV_DIMENSIONS],
) {
    // Reorthogonalize to keep nearly exhausted directions from reintroducing prior axes.
    for _ in 0..2 {
        for (direction, coefficient) in basis.iter().zip(coefficients.iter_mut()) {
            let projection = dot(vector, direction);
            *coefficient += f64::from(projection);
            add_scaled(vector, direction, -projection);
        }
    }
}

fn normalize(vector: &mut [f32], threshold: f32) -> bool {
    let norm = dot(vector, vector).sqrt();
    if norm <= threshold {
        return false;
    }
    let inverse = norm.recip();
    for value in vector {
        *value *= inverse;
    }
    true
}

type SmallMatrix = [[f64; KRYLOV_DIMENSIONS]; KRYLOV_DIMENSIONS];

fn diagonalize(matrix: &mut SmallMatrix, size: usize) -> ([f64; KRYLOV_DIMENSIONS], SmallMatrix) {
    // Cyclic Jacobi rotations give the eigenvectors as rows, including for tied eigenvalues.
    let mut vectors = [[0.0; KRYLOV_DIMENSIONS]; KRYLOV_DIMENSIONS];
    let mut diagonal = [0.0; KRYLOV_DIMENSIONS];
    for i in 0..size {
        diagonal[i] = matrix[i][i];
        vectors[i][i] = 1.0;
    }
    let tolerance = diagonal.iter().copied().fold(0.0_f64, f64::max) * 1e-10;
    for _ in 0..24 {
        let mut changed = false;
        for p in 0..size {
            for q in p + 1..size {
                let coupling = matrix[p][q];
                if coupling.abs() <= tolerance {
                    continue;
                }
                changed = true;
                let slope = (diagonal[q] - diagonal[p]) / (2.0 * coupling);
                let tangent = slope.signum() / (slope.abs() + slope.hypot(1.0));
                let cosine = 1.0 / tangent.hypot(1.0);
                let sine = tangent * cosine;
                diagonal[p] -= tangent * coupling;
                diagonal[q] += tangent * coupling;
                matrix[p][q] = 0.0;
                matrix[q][p] = 0.0;
                for k in 0..size {
                    if k != p && k != q {
                        let (a, b) = (matrix[p][k], matrix[q][k]);
                        matrix[p][k] = cosine * a - sine * b;
                        matrix[q][k] = sine * a + cosine * b;
                        matrix[k][p] = matrix[p][k];
                        matrix[k][q] = matrix[q][k];
                    }
                    let (a, b) = (vectors[p][k], vectors[q][k]);
                    vectors[p][k] = cosine * a - sine * b;
                    vectors[q][k] = sine * a + cosine * b;
                }
            }
        }
        if !changed {
            break;
        }
    }
    (diagonal, vectors)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pca_retains_repeated_leading_eigenvalues() {
        let rows: Vec<_> = [4.0, 4.0, 4.0, 2.0, 1.0]
            .into_iter()
            .enumerate()
            .flat_map(|(axis, magnitude)| {
                [-magnitude, magnitude].map(|value| {
                    let mut row = vec![0.0; 5];
                    row[axis] = value;
                    VectorRow {
                        memory_id: cobalt_core::ids::new_id(),
                        vector: row,
                        content: String::new(),
                    }
                })
            })
            .collect();
        let map = project(&rows).unwrap();
        assert!((map.explained_variance - 48.0 / 53.0).abs() < 1e-6);
        assert!(map.points[6..].iter().all(|point| {
            point
                .position
                .iter()
                .all(|coordinate| coordinate.abs() < 1e-4)
        }));
    }

    #[test]
    fn pca_projects_unsampled_rows_and_clamps_outliers() {
        let rows: Vec<_> = (0..FIT_ROWS * 2)
            .map(|i| {
                let value = match i {
                    0 => 1000.0,
                    _ if i % 4 < 2 => 1.0,
                    _ => -1.0,
                };
                VectorRow {
                    memory_id: cobalt_core::ids::new_id(),
                    vector: vec![value],
                    content: String::new(),
                }
            })
            .collect();
        let map = project(&rows).unwrap();
        assert_eq!(map.points.len(), rows.len());
        assert_eq!(map.points[0].position, [100.0, 0.0, 0.0]);
        assert_eq!(map.points[1].position, [100.0, 0.0, 0.0]);
        assert_eq!(map.points[3].position, [-100.0, 0.0, 0.0]);
        assert_eq!(map.explained_variance, 1.0);
    }
}
