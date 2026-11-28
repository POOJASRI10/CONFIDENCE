from fastapi.testclient import TestClient

from app.main import app


def application():
    return {
        "application_id": "platform-test",
        "applicant": {"full_name": "Jane Doe", "dob": "1990-01-23", "gender": "F",
                      "id_number": "AB123456"},
        "document": {"doc_type": "passport", "ocr": {
            "name": {"value": "Jane Doe", "confidence": 0.99},
            "dob": {"value": "1990-01-23", "confidence": 0.99},
            "gender": {"value": "F", "confidence": 0.99},
            "id_number": {"value": "AB123456", "confidence": 0.99},
        }},
    }


def post(body):
    # No lifespan: this endpoint does not require demo history initialization.
    return TestClient(app).post("/api/platform/compare", json=body)


def test_match_and_missing_ocr():
    body = application()
    result = post(body)
    assert result.status_code == 200
    assert all(row["verdict"] == "match" for row in result.json()["fields"])
    assert set(result.json()) == {"fields", "signals", "limitations", "score"}
    assert result.json()["score"] == 0
    assert all(set(row) == {"field", "entered", "document", "ocr_confidence", "match_score",
                            "verdict", "classification", "pattern", "explanation"}
               for row in result.json()["fields"])
    assert len(result.json()["fields"]) == 4
    del body["document"]["ocr"]["name"]
    incomplete = post(body)
    assert incomplete.status_code == 200
    assert incomplete.json()["score"] is None
    assert not any(row["field"] == "name" for row in incomplete.json()["fields"])
    body["document"]["ocr"]["name"] = {"value": " ", "confidence": 1}
    assert post(body).status_code == 200
    body["document"]["ocr"] = {}
    assert post(body).status_code == 422


def test_year_only_and_ambiguous_dates_are_uncertain():
    for entered, document in [("1990-01-01", "1990"), ("1990-01-02", "02/01/1990"),
                              ("01/02/1990", "1990-02-01"), ("invalid", "1990-01-23")]:
        body = application()
        body["applicant"]["dob"] = entered
        body["document"]["ocr"]["dob"]["value"] = document
        result = post(body).json()
        assert result["score"] is None
        assert next(r for r in result["fields"] if r["field"] == "dob")["verdict"] == "unreadable"


def test_id_typo_requires_review_and_preserves_signal():
    body = application()
    body["applicant"]["id_number"] = "AB123457"
    result = post(body).json()
    assert next(r for r in result["fields"] if r["field"] == "id_number")["verdict"] == "minor"
    assert any(s["id"] == "field_id_number" and s["action_hint"] == "confirm" for s in result["signals"])
    assert result["score"] == 10


def test_no_history_write_and_low_confidence_signal():
    from app.history import STORE
    before = len(STORE.all())
    body = application()
    body["document"]["ocr"]["name"]["confidence"] = 0.4
    result = post(body).json()
    assert any(s["id"] == "ocr_low_name" for s in result["signals"])
    assert len(STORE.all()) == before
    assert result["score"] is None
    assert next(r for r in result["fields"] if r["field"] == "name")["verdict"] == "unreadable"


def test_initials_and_signal_privacy():
    body = application()
    body["applicant"]["full_name"] = "J Doe"
    body["applicant"]["id_number"] = "AB123457"
    result = post(body).json()
    assert next(r for r in result["fields"] if r["field"] == "name")["verdict"] != "match"
    assert all(not s["evidence"] and "AB123457" not in s["description"] for s in result["signals"])


def test_shared_service_token(monkeypatch):
    monkeypatch.setenv("DATA_CONSISTENCY_SERVICE_TOKEN", "test-secret")
    client = TestClient(app)
    assert client.post("/api/platform/compare", json=application()).status_code == 401
    response = client.post("/api/platform/compare", json=application(),
                           headers={"X-Consistency-Token": "test-secret"})
    assert response.status_code == 200
