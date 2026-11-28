"""Platform image forensics stays independent of demo history and hides image/PII."""
from fastapi.testclient import TestClient

from app.cardgen import genuine_card, tamper_card
from app.history import STORE
from app.main import app


def _body():
    printed = {"name": "PRIVATE PERSON", "dob": "12/03/1995", "gender": "F",
               "id_number": "PRIVATE-123456", "address": "PRIVATE STREET"}
    image, boxes = genuine_card(printed, "TEST CARD", 741)
    return {
        "application_id": "PRIVATE-APPLICATION",
        "applicant": {"full_name": "PRIVATE PERSON", "dob": "1995-03-12", "gender": "F",
                      "id_number": "PRIVATE-123456", "address": "PRIVATE STREET"},
        "document": {"doc_type": "mock_id", "ocr": {key: {"value": value, "confidence": 0.98}
                                                    for key, value in printed.items()},
                     "image_b64": image, "field_boxes": boxes, "box_space": [1000, 630],
                     "capture_source": "live"},
    }


def _post(body):
    return TestClient(app).post("/api/platform/forensics", json=body)


def test_application_image_is_analyzed_without_history_or_pii(monkeypatch):
    before = len(STORE.all())
    monkeypatch.setattr(STORE, "find_fingerprint", lambda *args, **kwargs: (_ for _ in ()).throw(
        AssertionError("history was consulted")))
    response = _post(_body())
    assert response.status_code == 200, response.text
    data = response.json()
    assert set(data) == {"summary", "findings", "signals", "score", "limitations"}
    assert {row["field"] for row in data["findings"]} == {"name", "dob", "gender", "id_number", "address"}
    assert all(set(row) == {"field", "verdict", "indicators", "max_flat", "ela"}
               for row in data["findings"])
    assert all(row["verdict"] == "clean" for row in data["findings"])
    assert data["score"] == 0
    assert len(STORE.all()) == before
    serialized = response.text
    for private in ("PRIVATE PERSON", "PRIVATE-123456", "PRIVATE STREET", "PRIVATE-APPLICATION",
                    _body()["document"]["image_b64"][:100], "heatmap_jpeg_b64", "template_match"):
        assert private not in serialized


def test_focused_body_detects_field_edit_without_data_fusion():
    body = _body()["document"]
    image, boxes = tamper_card(body["image_b64"], body["field_boxes"], "dob", "12/03/1995", "12/03/1998")
    body.update(image_b64=image, field_boxes=boxes)
    body["ocr"]["dob"]["value"] = "12/03/1998"
    body.pop("doc_type")
    response = _post(body)
    assert response.status_code == 200, response.text
    data = response.json()
    assert next(row for row in data["findings"] if row["field"] == "dob")["verdict"] == "edited"
    assert data["score"] > 0
    assert any(signal["id"] == "forensic_dob" for signal in data["signals"])
    assert all("PRIVATE" not in signal["description"] and signal["evidence"] == {}
               for signal in data["signals"])
    assert "1998" not in response.text
    assert "Corroborated" not in response.text


def test_requires_valid_image_and_ocr_boxes():
    for change in (
        lambda body: body["document"].pop("image_b64"),
        lambda body: body["document"].update(image_b64="not base64"),
        lambda body: body["document"].update(field_boxes={}),
        lambda body: body["document"].update(field_boxes={"name": [0, 0, -1, 20]}),
        lambda body: body["document"].update(field_boxes={"PRIVATE PERSON": [0, 0, 20, 20]}),
    ):
        body = _body()
        change(body)
        assert _post(body).status_code == 422

    body = _body()
    body["document"]["capture_source"] = "PRIVATE PERSON"
    invalid = _post(body)
    assert invalid.status_code == 422
    assert "PRIVATE PERSON" not in invalid.text


def test_service_token_is_shared(monkeypatch):
    monkeypatch.setenv("DATA_CONSISTENCY_SERVICE_TOKEN", "test-secret")
    body = _body()
    client = TestClient(app)
    assert client.post("/api/platform/forensics", json=body).status_code == 401
    assert client.post("/api/platform/forensics", json=body,
                       headers={"X-Consistency-Token": "test-secret"}).status_code == 200
