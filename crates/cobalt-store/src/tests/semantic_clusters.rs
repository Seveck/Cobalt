use cobalt_core::graph::{ClusterMember, SemanticCluster, SemanticClusters};
use cobalt_core::ids::Id;
use cobalt_core::traits::GraphRepository;

use super::{MAIN_BRANCH_ID, new_id, params, sqlite_store};
use crate::db::sql_error;
use crate::vector::SqliteVec;

#[tokio::test]
async fn semantic_clusters_separate_topics_and_filter_branch_memories_deterministically() {
    let directory = tempfile::tempdir().unwrap();
    let store = sqlite_store(&directory).await;
    let ocean = [(); 5].map(|_| new_id());
    let space = [(); 3].map(|_| new_id());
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
            let insert = |id: Id, branch: Id, content: &str, status: &str, encrypted: bool| {
                conn.execute(
                    "INSERT INTO memories (id, branch_id, content, content_hash, category,
                       status, is_encrypted, ciphertext, nonce, chunk_tokens, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?1, 'note', ?4, ?5, ?6, ?6, 1, ?7, ?7)",
                    params![
                        id.to_string(),
                        branch.to_string(),
                        content,
                        status,
                        encrypted,
                        encrypted.then_some(&[0_u8][..]),
                        stamp
                    ],
                )
                .map_err(sql_error)
            };
            for (id, scale) in ocean.into_iter().zip([1e-30, 1.0, 10.0, 1000.0, 1e30]) {
                insert(
                    id,
                    MAIN_BRANCH_ID,
                    concat!(
                        "Coral coral CORAL, arrecife, Océano. shared shared shared shared ",
                        "ESTOS estos estos estos 12345 12345 12345 12345 mar mar mar mar"
                    ),
                    "active",
                    false,
                )?;
                SqliteVec::replace(conn, id, &[scale, 0.0, 0.0])?;
            }
            for (id, scale) in space.into_iter().zip([0.01, 1.0, 100.0]) {
                insert(
                    id,
                    MAIN_BRANCH_ID,
                    concat!(
                        "ÓRBITA órbita órbita, planeta, cometa. shared shared shared shared ",
                        "WITH with with with 67890 67890 67890 67890 sol sol sol sol"
                    ),
                    "active",
                    false,
                )?;
                SqliteVec::replace(conn, id, &[0.0, scale, 0.0])?;
            }
            for (status, encrypted) in [("archived", false), ("superseded", false), ("active", true)] {
                let id = new_id();
                let content = if encrypted { "" } else { "excluded" };
                insert(id, MAIN_BRANCH_ID, content, status, encrypted)?;
                SqliteVec::replace(conn, id, &[0.0, 0.0, 1.0])?;
            }
            insert(new_id(), MAIN_BRANCH_ID, "unembedded", "active", false)?;
            insert(side_memory, side, "unrelated", "active", false)?;
            SqliteVec::replace(conn, side_memory, &[0.0, 0.0, 1.0])?;
            Ok(())
        })
        .await
        .unwrap();

    let result = store.semantic_clusters(Some(MAIN_BRANCH_ID)).await.unwrap();
    assert_eq!(
        result,
        store.semantic_clusters(Some(MAIN_BRANCH_ID)).await.unwrap()
    );
    assert_eq!(
        result.clusters,
        vec![
            SemanticCluster {
                index: 0,
                size: 5,
                terms: ["coral", "arrecife", "océano"].map(str::to_string).into(),
            },
            SemanticCluster {
                index: 1,
                size: 3,
                terms: ["órbita", "cometa", "planeta"].map(str::to_string).into(),
            },
        ]
    );
    let mut expected_members: Vec<_> = ocean
        .map(|memory_id| ClusterMember {
            memory_id,
            cluster: 0,
        })
        .into_iter()
        .chain(space.map(|memory_id| ClusterMember {
            memory_id,
            cluster: 1,
        }))
        .collect();
    expected_members.sort_unstable_by_key(|member| member.memory_id);
    assert_eq!(result.members, expected_members);

    let active = store.semantic_clusters(None).await.unwrap();
    assert_eq!(active, store.semantic_clusters(Some(side)).await.unwrap());
    assert_eq!(active.clusters.len(), 1);
    assert_eq!(active.clusters[0].size, 1);
    assert_eq!(
        active.members,
        vec![ClusterMember {
            memory_id: side_memory,
            cluster: 0,
        }]
    );
}

#[tokio::test]
async fn semantic_clusters_are_empty_for_an_empty_branch() {
    let directory = tempfile::tempdir().unwrap();
    let store = sqlite_store(&directory).await;
    assert_eq!(
        store.semantic_clusters(None).await.unwrap(),
        SemanticClusters::default()
    );
}
