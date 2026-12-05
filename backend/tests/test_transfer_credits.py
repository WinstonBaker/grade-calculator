from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.database import Base, get_db
from backend.main import app


def test_transfer_credits_do_not_change_gpa_and_can_be_excluded(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'transfer.db'}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, autoflush=False)

    def override():
        with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = override
    try:
        with TestClient(app) as client:
            before = client.get('/api/gpa').json()
            created = client.post('/api/semesters', json={'year': 0, 'season': 'transfer'})
            assert created.status_code == 200
            semester = created.json()
            assert semester['name'] == 'Transfer'
            assert client.post('/api/semesters', json={'year': 2025, 'season': 'transfer'}).status_code == 409
            assert client.post('/api/courses', json={'semester_id': semester['id'], 'code': 'MATH', 'credits': 3}).status_code == 400
            item = client.post(f"/api/semesters/{semester['id']}/transfer-credits", json={'name': 'MATH', 'credits': 4.5, 'note': 'Community college'}).json()
            after = client.get('/api/gpa').json()
            assert after['total_credits'] == before['total_credits'] + 4.5
            assert after['transferred_credits'] == 4.5
            assert after['overall_gpa'] == before['overall_gpa']
            assert client.put(f"/api/semesters/{semester['id']}/transfer-credits/{item['id']}", json={'name': 'MATH 101', 'credits': 3.5, 'note': 'Updated'}).status_code == 200
            assert client.get('/api/gpa').json()['transferred_credits'] == 3.5
            client.patch(f"/api/semesters/{semester['id']}", json={'included': False})
            excluded = client.get('/api/gpa').json()
            assert excluded['transferred_credits'] == 0
            assert excluded['total_credits'] == before['total_credits']
    finally:
        app.dependency_overrides.clear()
