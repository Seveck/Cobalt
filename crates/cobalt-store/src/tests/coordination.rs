use chrono::TimeDelta;
use cobalt_core::coordination::{
    BOARD_RETENTION_DAYS, BoardFilter, BoardKind, BoardPage, Claim, ClaimOutcome, ClaimScope,
    CoordinationRepository, DEFAULT_CLAIM_TTL_SECS, MAX_BOARD_PAGE, MAX_BOARD_TEXT_CHARS,
    MAX_CLAIM_TTL_SECS, NewBoardEntry, NewClaim,
};
use cobalt_core::error::CobaltError;
use cobalt_core::ids::{Id, new_id, now, timestamp_to_sql};
use cobalt_core::model::{DeleteProjectContents, DeleteProjectRequest, NewProject, Project};
use cobalt_core::traits::{ConfigRepository, ProjectRepository, SnapshotRepository};
use rusqlite::{Connection, params};

use crate::db::sql_error;
use crate::{SCHEMA_VERSION, SqliteStore};

fn reservation(scope: &str, holder: &str, project_id: Option<Id>) -> NewClaim {
    NewClaim {
        project_id,
        scope: ClaimScope::parse(scope).unwrap(),
        holder: holder.into(),
        note: Some("Working on it".into()),
        ttl_secs: DEFAULT_CLAIM_TTL_SECS,
    }
}

fn granted(outcome: ClaimOutcome) -> Claim {
    let ClaimOutcome::Granted { claim } = outcome else {
        panic!("expected granted claim, got {outcome:?}");
    };
    assert!(claim.token.is_some());
    claim
}

fn board_note(text: &str, project_id: Option<Id>) -> NewBoardEntry {
    NewBoardEntry {
        project_id,
        kind: BoardKind::Note,
        author: "codex@worktree".into(),
        text: text.into(),
        task: None,
        refs: vec![],
    }
}

async fn store() -> (tempfile::TempDir, SqliteStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await
        .unwrap();
    (dir, store)
}

async fn project(store: &SqliteStore, name: &str) -> Project {
    store
        .create_project(NewProject {
            name: name.into(),
            root_path: None,
            color_hex: None,
        })
        .await
        .unwrap()
}

async fn expire_claim(store: &SqliteStore, claim_id: Id) {
    store
        .db
        .write(move |conn| {
            conn.execute(
                "UPDATE claims SET expires_at = ?1 WHERE id = ?2",
                params![
                    timestamp_to_sql(&(now() - TimeDelta::seconds(1))),
                    claim_id.to_string(),
                ],
            )
            .map_err(sql_error)?;
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn concurrent_overlapping_claims_grant_exactly_one() {
    let (dir, first_store) = store().await;
    let second_store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await
        .unwrap();
    let project_id = Some(project(&first_store, "Shared project").await.id);
    let (first, second) = tokio::join!(
        first_store.claim(reservation("path:src", "codex", project_id)),
        second_store.claim(reservation("path:src/ui.rs", "claude", project_id)),
    );
    let (claim, held_by) = match (first.unwrap(), second.unwrap()) {
        (ClaimOutcome::Granted { claim }, ClaimOutcome::Conflict { held_by })
        | (ClaimOutcome::Conflict { held_by }, ClaimOutcome::Granted { claim }) => (claim, held_by),
        outcomes => panic!("expected one grant and one conflict, got {outcomes:?}"),
    };
    assert!(claim.token.is_some());
    assert_eq!(
        held_by,
        Claim {
            token: None,
            ..claim
        }
    );
    assert_eq!(
        first_store.list_claims(project_id).await.unwrap(),
        [held_by]
    );
}

#[tokio::test]
async fn concurrent_independent_paths_are_both_granted() {
    let (dir, first_store) = store().await;
    let second_store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await
        .unwrap();
    let (first, second) = tokio::join!(
        first_store.claim(reservation("path:src", "codex", None)),
        second_store.claim(reservation("path:src2/ui.rs", "claude", None)),
    );
    assert_ne!(granted(first.unwrap()).id, granted(second.unwrap()).id);
    assert_eq!(first_store.list_claims(None).await.unwrap().len(), 2);
}

#[tokio::test]
async fn expired_claim_can_be_replaced_and_its_token_stays_invalid() {
    let (_dir, store) = store().await;
    let old = granted(
        store
            .claim(reservation("path:src", "codex", None))
            .await
            .unwrap(),
    );
    let old_token = old.token.unwrap();
    expire_claim(&store, old.id).await;

    assert!(store.list_claims(None).await.unwrap().is_empty());
    assert!(matches!(
        store.renew_claim(old_token, 60).await,
        Err(CobaltError::NotFound(_))
    ));
    assert!(!store.release_claim(old_token).await.unwrap());

    let new = granted(
        store
            .claim(reservation("path:src", "claude", None))
            .await
            .unwrap(),
    );
    assert_ne!(old.id, new.id);
    assert_ne!(old.token, new.token);
    assert!(matches!(
        store.renew_claim(old_token, 60).await,
        Err(CobaltError::NotFound(_))
    ));
    assert!(!store.release_claim(old_token).await.unwrap());
    assert_eq!(
        store.list_claims(None).await.unwrap(),
        [Claim { token: None, ..new }]
    );
    assert_eq!(
        store
            .db
            .read(|conn| {
                conn.query_row("SELECT count(*) FROM claims", [], |row| {
                    row.get::<_, i64>(0)
                })
                .map_err(sql_error)
            })
            .await
            .unwrap(),
        1
    );
}

#[tokio::test]
async fn same_holder_reclaim_and_renew_keep_the_token() {
    let (_dir, store) = store().await;
    let min_ttl = granted(
        store
            .claim(NewClaim {
                ttl_secs: 0,
                ..reservation("task:short claim", "codex", None)
            })
            .await
            .unwrap(),
    );
    assert_eq!(
        min_ttl.expires_at - min_ttl.created_at,
        TimeDelta::seconds(1)
    );

    let mut request = reservation("task:Deploy", "codex", None);
    let first = granted(store.claim(request.clone()).await.unwrap());

    request.ttl_secs = DEFAULT_CLAIM_TTL_SECS * 2;
    let extended = granted(store.claim(request).await.unwrap());
    assert_eq!(extended.id, first.id);
    assert_eq!(extended.token, first.token);
    assert_eq!(extended.created_at, first.created_at);
    assert!(extended.expires_at > first.expires_at);

    let token = first.token.unwrap();
    let before = now();
    let renewed = store.renew_claim(token, u32::MAX).await.unwrap();
    let max_ttl = TimeDelta::seconds(i64::from(MAX_CLAIM_TTL_SECS));
    assert!(renewed.expires_at >= before + max_ttl - TimeDelta::milliseconds(1));
    assert!(renewed.expires_at <= now() + max_ttl);
    assert_eq!(renewed.id, first.id);
    assert_eq!(renewed.token, Some(token));
    assert_eq!(store.renew_claim(token, 1).await.unwrap(), renewed);
}

#[tokio::test]
async fn release_frees_the_scope_and_listing_omits_tokens() {
    let (_dir, store) = store().await;
    let first = granted(
        store
            .claim(reservation("path:src", "codex", None))
            .await
            .unwrap(),
    );
    let second = granted(
        store
            .claim(reservation("task:review", "claude", None))
            .await
            .unwrap(),
    );
    let listed = store.list_claims(None).await.unwrap();
    assert_eq!(
        listed.iter().map(|claim| claim.id).collect::<Vec<_>>(),
        [first.id, second.id]
    );
    assert!(listed.iter().all(|claim| claim.token.is_none()));
    assert!(
        serde_json::to_value(&listed)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .all(|claim| claim.get("token").is_none())
    );

    let token = first.token.unwrap();
    assert!(store.release_claim(token).await.unwrap());
    assert!(!store.release_claim(token).await.unwrap());
    assert!(matches!(
        store.renew_claim(token, 60).await,
        Err(CobaltError::NotFound(_))
    ));
    let replacement = granted(
        store
            .claim(reservation("path:src/lib.rs", "claude", None))
            .await
            .unwrap(),
    );
    assert_ne!(replacement.token, first.token);
}

#[tokio::test]
async fn claims_and_board_isolate_projects_and_global_scope() {
    let (_dir, store) = store().await;
    let first = Some(project(&store, "First").await.id);
    let second = Some(project(&store, "Second").await.id);
    let scopes = [(first, "codex"), (None, "claude"), (second, "other")];
    for (project_id, holder) in scopes {
        granted(
            store
                .claim(reservation("path:src", holder, project_id))
                .await
                .unwrap(),
        );
        store
            .post_board(board_note(holder, project_id))
            .await
            .unwrap();
    }
    for (project_id, holder) in scopes {
        let claims = store.list_claims(project_id).await.unwrap();
        assert_eq!(claims.len(), 1);
        assert_eq!(claims[0].holder, holder);
        let page = store.read_board(project_id, 0, 1).await.unwrap();
        assert_eq!(page.entries.len(), 1);
        assert_eq!(page.entries[0].text, holder);
        assert!(!page.more);
    }
}

#[tokio::test]
async fn all_claims_lists_active_projects_and_global_oldest_first_without_tokens() {
    let (_dir, store) = store().await;
    let first_project = Some(project(&store, "First").await.id);
    let second_project = Some(project(&store, "Second").await.id);
    let scopes = [
        (first_project, "first"),
        (None, "global"),
        (second_project, "second"),
    ];
    let mut expected = Vec::new();
    for (project_id, holder) in scopes {
        let claim = granted(
            store
                .claim(reservation("path:src", holder, project_id))
                .await
                .unwrap(),
        );
        expected.push(Claim {
            token: None,
            ..claim
        });
    }
    let expired = granted(
        store
            .claim(reservation("task:expired", "first", first_project))
            .await
            .unwrap(),
    );
    expire_claim(&store, expired.id).await;

    let listed = store.list_all_claims().await.unwrap();
    assert_eq!(listed, expected);
    assert!(
        serde_json::to_value(&listed)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .all(|claim| claim.get("token").is_none())
    );
}

#[tokio::test]
async fn force_release_claim_frees_scope_and_rejects_missing_or_expired_ids() {
    let (_dir, store) = store().await;
    let project_id = Some(project(&store, "Shared project").await.id);
    let first = granted(
        store
            .claim(reservation("path:src", "codex", project_id))
            .await
            .unwrap(),
    );
    let replacement = reservation("path:src/lib.rs", "claude", project_id);
    assert!(
        !store
            .force_release_claim(first.token.unwrap())
            .await
            .unwrap()
    );
    assert!(matches!(
        store.claim(replacement.clone()).await.unwrap(),
        ClaimOutcome::Conflict { .. }
    ));

    assert!(store.force_release_claim(first.id).await.unwrap());
    let replacement = granted(store.claim(replacement).await.unwrap());
    assert!(!store.force_release_claim(first.id).await.unwrap());
    assert!(matches!(
        store.renew_claim(first.token.unwrap(), 60).await,
        Err(CobaltError::NotFound(_))
    ));

    expire_claim(&store, replacement.id).await;
    assert!(!store.force_release_claim(replacement.id).await.unwrap());
}

#[tokio::test]
async fn coordination_writes_are_refused_in_read_only_mode() {
    let (_dir, store) = store().await;
    let claim = granted(
        store
            .claim(reservation("task:existing", "codex", None))
            .await
            .unwrap(),
    );
    let token = claim.token.unwrap();
    let original = store
        .post_board(board_note("Existing entry", None))
        .await
        .unwrap();
    let mut settings = store.load_settings().await.unwrap();
    settings.read_only = true;
    store.save_settings(&settings).await.unwrap();

    assert!(matches!(
        store.claim(reservation("task:new", "claude", None)).await,
        Err(CobaltError::ReadOnly)
    ));
    assert!(matches!(
        store.renew_claim(token, MAX_CLAIM_TTL_SECS).await,
        Err(CobaltError::ReadOnly)
    ));
    assert!(matches!(
        store.release_claim(token).await,
        Err(CobaltError::ReadOnly)
    ));
    assert!(matches!(
        store.post_board(board_note("Refused entry", None)).await,
        Err(CobaltError::ReadOnly)
    ));
    assert!(matches!(
        store.force_release_claim(claim.id).await,
        Err(CobaltError::ReadOnly)
    ));
    assert_eq!(
        store.list_all_claims().await.unwrap(),
        [Claim {
            token: None,
            ..claim
        }]
    );
    assert_eq!(
        store.read_board_all(0, 10).await.unwrap().entries,
        [original]
    );
}

#[tokio::test]
async fn board_pages_by_cursor_and_clamps_limits() {
    let (_dir, store) = store().await;
    let refs = vec![new_id(), new_id()];
    let note = "界".repeat(MAX_BOARD_TEXT_CHARS);
    let first = store
        .post_board(NewBoardEntry {
            kind: BoardKind::Decision,
            task: Some("launch".into()),
            refs: refs.clone(),
            ..board_note(&note, None)
        })
        .await
        .unwrap();
    assert_eq!(first.refs, refs);
    assert_eq!(first.text, note);
    assert!(matches!(
        store.post_board(board_note(&(note + "界"), None)).await,
        Err(CobaltError::InvalidInput(_))
    ));
    let kinds = [
        BoardKind::Blocker,
        BoardKind::Next,
        BoardKind::Done,
        BoardKind::Note,
    ];
    let mut rest = Vec::new();
    for i in 0..=MAX_BOARD_PAGE {
        let entry = store
            .post_board(NewBoardEntry {
                kind: kinds[i as usize % kinds.len()],
                ..board_note(&format!("Note {i}"), None)
            })
            .await
            .unwrap();
        rest.push(entry);
    }
    let small = store.read_board(None, 0, 0).await.unwrap();
    assert_eq!(
        small,
        BoardPage {
            next_cursor: first.seq,
            entries: vec![first],
            more: true
        }
    );
    let large = store
        .read_board(None, small.next_cursor, u32::MAX)
        .await
        .unwrap();
    let limit = MAX_BOARD_PAGE as usize;
    assert_eq!(large.entries, rest[..limit]);
    assert_eq!(large.next_cursor, rest[limit - 1].seq);
    assert!(large.more);
    let last = store.read_board(None, large.next_cursor, 2).await.unwrap();
    assert_eq!(last.entries, rest[limit..]);
    assert_eq!(last.next_cursor, rest[limit].seq);
    assert!(!last.more);
    assert_eq!(
        store.read_board(None, last.next_cursor, 2).await.unwrap(),
        BoardPage {
            entries: vec![],
            next_cursor: last.next_cursor,
            more: false
        }
    );
}

#[tokio::test]
async fn board_all_mixes_projects_and_global_and_pages_by_cursor() {
    let (_dir, store) = store().await;
    let first_project = Some(project(&store, "First").await.id);
    let second_project = Some(project(&store, "Second").await.id);
    let scopes = [first_project, None, second_project];
    let mut expected = Vec::new();
    let page_limit = MAX_BOARD_PAGE as usize;
    for index in 0..page_limit + 2 {
        let note = board_note(&format!("Note {index}"), scopes[index % scopes.len()]);
        expected.push(store.post_board(note).await.unwrap());
    }

    let first = store.read_board_all(0, 0).await.unwrap();
    assert_eq!(first.entries, expected[..1]);
    assert_eq!(first.next_cursor, expected[0].seq);
    assert!(first.more);

    let middle = store
        .read_board_all(first.next_cursor, u32::MAX)
        .await
        .unwrap();
    assert_eq!(middle.entries, expected[1..=page_limit]);
    assert_eq!(middle.next_cursor, expected[page_limit].seq);
    assert!(middle.more);

    let last = store.read_board_all(middle.next_cursor, 1).await.unwrap();
    assert_eq!(last.entries, expected[page_limit + 1..]);
    assert_eq!(last.next_cursor, expected[page_limit + 1].seq);
    assert!(!last.more);

    let after = last.next_cursor + 1;
    assert_eq!(
        store.read_board_all(after, 1).await.unwrap(),
        BoardPage {
            entries: vec![],
            next_cursor: after,
            more: false,
        }
    );

    let latest = store
        .read_board_latest(BoardFilter::All, u32::MAX)
        .await
        .unwrap();
    assert_eq!(latest.entries, expected[2..]);
    assert_eq!(latest.next_cursor, last.next_cursor);
    assert!(!latest.more);
}

#[tokio::test]
async fn latest_board_page_filters_before_selecting_the_newest_entries() {
    let (_dir, store) = store().await;
    let first = Some(project(&store, "First").await.id);
    let second = Some(project(&store, "Second").await.id);
    let mut entries = Vec::new();
    for (index, scope) in [first, None, first, second, None, first, second]
        .into_iter()
        .enumerate()
    {
        entries.push(
            store
                .post_board(board_note(&format!("Note {index}"), scope))
                .await
                .unwrap(),
        );
    }

    for (filter, limit, indices) in [
        (BoardFilter::All, 2, vec![5, 6]),
        (BoardFilter::Project(first), 2, vec![2, 5]),
        (BoardFilter::Project(None), 2, vec![1, 4]),
        (BoardFilter::Project(second), 0, vec![6]),
        (BoardFilter::Project(Some(new_id())), 2, vec![]),
    ] {
        let expected: Vec<_> = indices
            .into_iter()
            .map(|index| entries[index].clone())
            .collect();
        assert_eq!(
            store.read_board_latest(filter, limit).await.unwrap(),
            BoardPage {
                next_cursor: expected.last().map_or(0, |entry| entry.seq),
                entries: expected,
                more: false,
            }
        );
    }
}

#[tokio::test]
async fn snapshot_restore_keeps_live_claims_entries_and_board_sequence() {
    let (_dir, store) = store().await;
    let saved_project = project(&store, "Present in snapshot").await;
    let released = granted(
        store
            .claim(reservation("task:restore", "codex", None))
            .await
            .unwrap(),
    );
    let old_entry = store
        .post_board(board_note("Before snapshot", None))
        .await
        .unwrap();
    let snapshot = store.create_snapshot("Before reclaim").await.unwrap();

    let released_token = released.token.unwrap();
    assert!(store.release_claim(released_token).await.unwrap());
    let replacement = granted(
        store
            .claim(reservation("task:restore", "claude", None))
            .await
            .unwrap(),
    );
    let new_claim = granted(
        store
            .claim(reservation("task:restore", "codex", Some(saved_project.id)))
            .await
            .unwrap(),
    );
    let new_entry = store
        .post_board(board_note("Live entry", Some(saved_project.id)))
        .await
        .unwrap();
    let removed_tail = store
        .post_board(board_note("Removed tail", None))
        .await
        .unwrap();
    store
        .db
        .write(move |conn| {
            conn.execute(
                "DELETE FROM board_entries WHERE seq IN (?1, ?2)",
                params![old_entry.seq, removed_tail.seq],
            )
            .map_err(sql_error)?;
            Ok(())
        })
        .await
        .unwrap();

    store.restore_snapshot(snapshot.id).await.unwrap();

    assert_eq!(
        store.list_claims(None).await.unwrap(),
        [Claim {
            token: None,
            ..replacement.clone()
        }]
    );
    assert_eq!(
        store.list_claims(Some(saved_project.id)).await.unwrap(),
        [Claim {
            token: None,
            ..new_claim
        }]
    );
    assert!(matches!(
        store
            .renew_claim(released_token, DEFAULT_CLAIM_TTL_SECS)
            .await,
        Err(CobaltError::NotFound(_))
    ));
    let renewed = store
        .renew_claim(replacement.token.unwrap(), DEFAULT_CLAIM_TTL_SECS)
        .await
        .unwrap();
    assert_eq!(renewed.id, replacement.id);
    assert_eq!(
        store.get_project(saved_project.id).await.unwrap(),
        Some(saved_project)
    );
    assert_eq!(
        store.read_board_all(0, 10).await.unwrap().entries,
        [new_entry]
    );

    let posted = store
        .post_board(board_note("After restore", None))
        .await
        .unwrap();
    assert!(posted.seq > removed_tail.seq);
    assert_eq!(
        store.read_board_all(removed_tail.seq, 10).await.unwrap(),
        BoardPage {
            next_cursor: posted.seq,
            entries: vec![posted],
            more: false,
        }
    );
}

#[tokio::test]
async fn snapshot_restore_drops_coordination_for_recreated_project() {
    let (dir, store) = store().await;
    let input = NewProject {
        name: "Project X".into(),
        root_path: Some(dir.path().join("project-x").to_string_lossy().into_owned()),
        color_hex: None,
    };
    let original = store.create_project(input.clone()).await.unwrap();
    let snapshot = store
        .create_snapshot("Before project deletion")
        .await
        .unwrap();
    store
        .delete_project(DeleteProjectRequest {
            id: original.id,
            contents: DeleteProjectContents::Delete,
            move_to: None,
        })
        .await
        .unwrap();
    let recreated = store.create_project(input).await.unwrap();
    assert_ne!(recreated.id, original.id);

    let global_claim = granted(
        store
            .claim(reservation("task:restore", "claude", None))
            .await
            .unwrap(),
    );
    let global_entry = store
        .post_board(board_note("Global entry", None))
        .await
        .unwrap();
    granted(
        store
            .claim(reservation("task:restore", "codex", Some(recreated.id)))
            .await
            .unwrap(),
    );
    for text in ["First project entry", "Second project entry"] {
        store
            .post_board(board_note(text, Some(recreated.id)))
            .await
            .unwrap();
    }
    let live_cursor = store.read_board_all(0, 10).await.unwrap().next_cursor;

    store.restore_snapshot(snapshot.id).await.unwrap();

    assert_eq!(store.get_project(recreated.id).await.unwrap(), None);
    for id in [original.id, recreated.id] {
        assert!(store.list_claims(Some(id)).await.unwrap().is_empty());
    }
    assert_eq!(
        store.find_project_by_name(&original.name).await.unwrap(),
        Some(original)
    );
    assert_eq!(
        store.list_claims(None).await.unwrap(),
        [Claim {
            token: None,
            ..global_claim
        }]
    );
    assert_eq!(
        store.read_board_all(0, 10).await.unwrap().entries,
        [global_entry]
    );

    let posted = store
        .post_board(board_note("After restore", None))
        .await
        .unwrap();
    assert!(posted.seq > live_cursor);
    assert_eq!(
        store.read_board_all(live_cursor, 10).await.unwrap().entries,
        [posted]
    );
}

#[tokio::test]
async fn snapshot_restore_keeps_higher_snapshot_board_sequence() {
    let (_dir, store) = store().await;
    let before = store
        .post_board(board_note("Before snapshot", None))
        .await
        .unwrap();
    let snapshot = store
        .create_snapshot("Higher board sequence")
        .await
        .unwrap();
    // Simulate a live database with a lower sequence than the snapshot.
    store
        .db
        .write(|conn| {
            conn.execute_batch(
                "DELETE FROM board_entries;
                 UPDATE sqlite_sequence SET seq = 0 WHERE name = 'board_entries';",
            )
            .map_err(sql_error)
        })
        .await
        .unwrap();

    store.restore_snapshot(snapshot.id).await.unwrap();

    assert!(
        store
            .read_board_all(0, 10)
            .await
            .unwrap()
            .entries
            .is_empty()
    );
    let posted = store
        .post_board(board_note("After restore", None))
        .await
        .unwrap();
    assert!(posted.seq > before.seq);
}

#[tokio::test]
async fn board_prunes_old_entries_and_keeps_cursor_monotonic() {
    let (_dir, store) = store().await;
    let project_id = Some(project(&store, "Archived discussion").await.id);
    let expired = store
        .post_board(board_note("Old project entry", project_id))
        .await
        .unwrap();
    store
        .db
        .write(|conn| {
            conn.execute(
                "UPDATE board_entries SET created_at = ?1",
                [timestamp_to_sql(
                    &(now() - TimeDelta::days(BOARD_RETENTION_DAYS + 1)),
                )],
            )
            .map_err(sql_error)?;
            Ok(())
        })
        .await
        .unwrap();

    let fresh = store
        .post_board(board_note("New global entry", None))
        .await
        .unwrap();
    assert!(fresh.seq > expired.seq);
    let page = store.read_board(None, expired.seq, 10).await.unwrap();
    assert_eq!(page.entries, [fresh]);
    assert!(!page.more);
    let page = store.read_board(project_id, 0, 10).await.unwrap();
    assert!(page.entries.is_empty());
    assert_eq!(
        store
            .db
            .read(|conn| {
                conn.query_row("SELECT count(*) FROM board_entries", [], |row| {
                    row.get::<_, i64>(0)
                })
                .map_err(sql_error)
            })
            .await
            .unwrap(),
        1
    );
}

#[tokio::test]
async fn v8_database_upgrades_in_place_and_preserves_existing_data() {
    let (dir, store) = store().await;
    let path = dir.path().join("cobalt.db");
    let legacy = project(&store, "Existing v8 project").await;
    let project_id = Some(legacy.id);
    drop(store);
    {
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("DROP TABLE claims; DROP TABLE board_entries; PRAGMA user_version = 8;")
            .unwrap();
    }

    let store = SqliteStore::open_at(path.clone()).await.unwrap();
    assert_eq!(
        store
            .db
            .read(|conn| conn
                .pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0))
                .map_err(sql_error))
            .await
            .unwrap(),
        SCHEMA_VERSION
    );
    assert_eq!(store.get_project(legacy.id).await.unwrap(), Some(legacy));
    let claim = granted(
        store
            .claim(reservation("task:migration", "codex", project_id))
            .await
            .unwrap(),
    );
    let entry = store
        .post_board(board_note("After migration", project_id))
        .await
        .unwrap();
    drop(store);

    let store = SqliteStore::open_at(path).await.unwrap();
    assert_eq!(
        store.list_claims(project_id).await.unwrap(),
        [Claim {
            token: None,
            ..claim
        }]
    );
    assert_eq!(
        store.read_board(project_id, 0, 10).await.unwrap().entries,
        [entry]
    );
}
