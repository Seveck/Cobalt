use cobalt_core::graph::VectorMap;
use cobalt_core::ids::Id;
use cobalt_core::traits::GraphRepository;

use super::{MAIN_BRANCH_ID, new_id, params, sqlite_store};
use crate::db::sql_error;
use crate::vector::SqliteVec;

fn distance(a: [f32; 3], b: [f32; 3]) -> f32 {
    a.iter()
        .zip(b)
        .map(|(x, y)| (x - y).powi(2))
        .sum::<f32>()
        .sqrt()
}

#[tokio::test]
async fn vector_map_preserves_clusters_and_filters_branch_memories() {
    let directory = tempfile::tempdir().unwrap();
    let store = sqlite_store(&directory).await;
    let clusters: [[Id; 8]; 3] = std::array::from_fn(|_| std::array::from_fn(|_| new_id()));
    let side = new_id();
    let side_memory = new_id();

    store
        .db
        .write(move |conn| {
            let stamp = crate::repositories::stamp();
            conn.execute("UPDATE branches SET is_active = 0", [])
                .map_err(sql_error)?;
            conn.execute(
                "INSERT INTO branches (id, name, created_at, is_active) VALUES (?1, 'side', ?2, 1)",
                params![side.to_string(), stamp],
            )
            .map_err(sql_error)?;
            let insert = |id: Id, branch: Id, status: &str, encrypted: bool| {
                conn.execute(
                    "INSERT INTO memories (id, branch_id, content, content_hash, category,
                       status, is_encrypted, ciphertext, nonce, chunk_tokens, created_at, updated_at)
                     VALUES (?1, ?2, '', ?1, 'note', ?3, ?4, ?5, ?5, 1, ?6, ?6)",
                    params![
                        id.to_string(),
                        branch.to_string(),
                        status,
                        encrypted,
                        encrypted.then_some(&[0_u8][..]),
                        stamp
                    ],
                )
                .map_err(sql_error)
            };
            for (axis, cluster) in clusters.iter().enumerate() {
                for (i, &id) in cluster.iter().enumerate() {
                    insert(id, MAIN_BRANCH_ID, "active", false)?;
                    let mut vector = [i as f32 * 0.01; 3];
                    vector[axis] += 10.0;
                    SqliteVec::replace(conn, id, &vector)?;
                }
            }
            for (status, encrypted) in [("archived", false), ("superseded", false), ("active", true)]
            {
                let id = new_id();
                insert(id, MAIN_BRANCH_ID, status, encrypted)?;
                SqliteVec::replace(conn, id, &[50.0, 50.0, 50.0])?;
            }
            insert(new_id(), MAIN_BRANCH_ID, "active", false)?;
            insert(side_memory, side, "active", false)?;
            SqliteVec::replace(conn, side_memory, &[1.0, 2.0, 3.0])?;
            Ok(())
        })
        .await
        .unwrap();

    let map = store.vector_map(Some(MAIN_BRANCH_ID)).await.unwrap();
    assert_eq!(map, store.vector_map(Some(MAIN_BRANCH_ID)).await.unwrap());
    assert_eq!(map.points.len(), 24);
    assert_eq!(map.dimensions, 3);
    assert!((map.explained_variance - 1.0).abs() < 1e-5);
    assert!(
        map.points
            .iter()
            .all(|point| distance(point.position, [0.0; 3]) <= 100.00001)
    );
    let positions = clusters.map(|cluster| {
        cluster.map(|id| {
            map.points
                .iter()
                .find(|point| point.memory_id == id)
                .unwrap()
                .position
        })
    });
    for (i, cluster) in positions.iter().enumerate() {
        for &position in cluster {
            assert!(distance(cluster[0], position) < 2.0);
            for other in &positions[..i] {
                for &other_position in other {
                    assert!(distance(position, other_position) > 100.0);
                }
            }
        }
    }

    let active = store.vector_map(None).await.unwrap();
    assert_eq!(active, store.vector_map(Some(side)).await.unwrap());
    assert_eq!(active.points.len(), 1);
    assert_eq!(active.points[0].memory_id, side_memory);
    assert_eq!(active.points[0].position, [0.0; 3]);
}

#[tokio::test]
async fn vector_map_is_empty_without_embeddings() {
    let directory = tempfile::tempdir().unwrap();
    let store = sqlite_store(&directory).await;
    assert_eq!(
        store.vector_map(None).await.unwrap(),
        VectorMap {
            points: Vec::new(),
            explained_variance: 0.0,
            dimensions: 0,
        }
    );
}
