use crate::tv_pairing::{Decision, PairError, PairRequest, Pairings};
use std::time::{Duration, Instant};

fn fixture(install: &str, credential: [u8; 32]) -> PairRequest {
    PairRequest {
        id: uuid::Uuid::new_v4(),
        install: install.into(),
        name: "我的手机".into(),
        credential,
        comparison: "12345678".into(),
    }
}

#[test]
fn approval_rejection_and_unblocking_survive_restarting_the_tv() {
    let dir = tempfile::tempdir().unwrap();
    let now = Instant::now();
    let file = dir.path().join("pairings.json");
    let mut pairing = Pairings::load(file.clone()).unwrap();
    let prompt = pairing
        .request(fixture("first-install", [3; 32]), now)
        .unwrap();
    pairing.decide(prompt.id, Decision::Deny, now).unwrap();
    assert_eq!(
        pairing.check("first-install", &[3; 32]),
        Err(PairError::NeedsApproval)
    );
    let prompt = pairing
        .request(fixture("first-install", [3; 32]), now)
        .unwrap();
    pairing.decide(prompt.id, Decision::Block, now).unwrap();
    let mut pairing = Pairings::load(file.clone()).unwrap();
    assert_eq!(
        pairing.check("first-install", &[3; 32]),
        Err(PairError::Blocked)
    );
    assert_eq!(
        pairing
            .request(fixture("first-install", [3; 32]), now)
            .unwrap_err(),
        PairError::Blocked
    );
    pairing.remove("first-install", true).unwrap();
    let prompt = pairing
        .request(fixture("first-install", [3; 32]), now)
        .unwrap();
    pairing.decide(prompt.id, Decision::Allow, now).unwrap();
    let pairing = Pairings::load(file).unwrap();
    assert!(pairing.check("first-install", &[3; 32]).is_ok());
    assert_eq!(
        pairing.check("new-install", &[3; 32]),
        Err(PairError::NeedsApproval)
    );
    assert_eq!(
        pairing.check("first-install", &[6; 32]),
        Err(PairError::NeedsApproval)
    );
}

#[test]
fn forgetting_and_pairing_again_replaces_the_previous_credential_only_after_approval() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("pairings.json");
    let now = Instant::now();
    let mut pairing = Pairings::load(file.clone()).unwrap();
    let original = pairing
        .request(fixture("same-install", [1; 32]), now)
        .unwrap();
    pairing.decide(original.id, Decision::Allow, now).unwrap();
    let replacement = pairing
        .request(fixture("same-install", [2; 32]), now)
        .unwrap();
    assert!(pairing.check("same-install", &[1; 32]).is_ok());
    assert_eq!(
        pairing.check("same-install", &[2; 32]),
        Err(PairError::NeedsApproval)
    );
    pairing
        .decide(replacement.id, Decision::Allow, now)
        .unwrap();
    assert!(pairing.check("same-install", &[2; 32]).is_ok());
    assert_eq!(
        pairing.check("same-install", &[1; 32]),
        Err(PairError::NeedsApproval)
    );
    pairing.remove("same-install", false).unwrap();
    let pairing = Pairings::load(file).unwrap();
    assert_eq!(
        pairing.check("same-install", &[2; 32]),
        Err(PairError::NeedsApproval)
    );
}

#[test]
fn approving_expired_or_superseded_requests_cannot_create_authorization() {
    let dir = tempfile::tempdir().unwrap();
    let now = Instant::now();
    let mut pairing = Pairings::load(dir.path().join("pairings.json")).unwrap();
    let first = pairing.request(fixture("first", [1; 32]), now).unwrap();
    assert_eq!(
        pairing
            .request(fixture("second", [2; 32]), now)
            .unwrap_err(),
        PairError::Pending
    );
    let later = now + Duration::from_secs(90);
    assert_eq!(
        pairing.decide(first.id, Decision::Allow, later),
        Err(PairError::Expired)
    );
    let second = pairing.request(fixture("second", [2; 32]), later).unwrap();
    assert_ne!(first.id, second.id);
    assert_eq!(
        pairing.decide(first.id, Decision::Allow, later),
        Err(PairError::Expired)
    );
    assert_eq!(
        pairing.check("first", &[1; 32]),
        Err(PairError::NeedsApproval)
    );
}
