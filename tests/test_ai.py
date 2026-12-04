import base64
import json

import pytest
from fastapi.testclient import TestClient

from app import ai, config, settings
from app.main import app

client = TestClient(app)


def test_everything_is_demo_without_langflow():
    s = client.get('/api/ai/status').json()
    assert set(s['flows']) == set(ai.FEATURES)
    assert {f['mode'] for f in s['flows'].values()} == {'demo'}


@pytest.mark.parametrize('feature, payload, key', [
    ('support_triage', {'subject': 'Smoke from the inverter', 'customer': {'first_name': 'Anna'}}, 'urgency'),
    ('handover_summary', {'transcript': [{'from': 'customer', 'text': 'Can I get a quote?'}]}, 'lead_score'),
    ('reply_draft', {'type': 'Sales', 'customer': {'name': 'Tom K'}}, 'reply'),
    ('knowledge_gaps', {'questions': [{'q': 'Do you work in Belgium?', 'count': 3}]}, 'groups'),
    ('knowledge_ingest', {'action': 'upsert', 'id': 'x', 'text': 'hello'}, 'chunks'),
])
def test_demo_answers_have_the_flow_shape(feature, payload, key):
    r = client.post('/api/ai/' + feature, json={'input': payload})
    assert r.status_code == 200, r.text
    assert r.json()['source'] == 'demo' and key in r.json()['result']


def test_demo_triage_puts_safety_first():
    r = client.post('/api/ai/support_triage', json={'input': {'subject': 'Smoke and a burning smell'}}).json()['result']
    assert r['urgency'] == 'urgent' and r['needs_technician'] and '112' in r['self_fix']


def test_file_rules():
    b64 = base64.b64encode(b'fake image').decode()
    assert client.post('/api/ai/bill_reader', json={'input': {}, 'file': {'name': 'bill.jpg', 'data_b64': b64}}).json()['result']['yearly_kwh'] > 0
    assert client.post('/api/ai/reply_draft', json={'input': {}, 'file': {'name': 'x', 'data_b64': b64}}).status_code == 502
    assert client.post('/api/ai/bill_reader', json={'input': {}, 'file': {'name': 'x', 'data_b64': 'not base64!'}}).status_code == 502
    assert client.post('/api/ai/nothing', json={'input': {}}).status_code == 404


class FakeLangflow:
    '''Stands in for a Langflow server: records requests, answers like /api/v1/run does.'''
    def __init__(self, text):
        self.text, self.calls = text, []

    def post(self, url, json=None, headers=None, files=None, timeout=None):
        self.calls.append({'url': url, 'json': json, 'headers': headers, 'files': files})
        if '/files/upload/' in url:
            return FakeResponse({'flowId': 'f', 'file_path': 'f/2026-12-04_bill.jpg'})
        return FakeResponse({'session_id': 's', 'outputs': [{'outputs': [{'results': {'message': {'text': self.text}}}]}]})


class FakeResponse:
    def __init__(self, body):
        self.body = body

    def raise_for_status(self):
        pass

    def json(self):
        return self.body


@pytest.fixture
def langflow(monkeypatch):
    monkeypatch.setattr(config, 'LANGFLOW_URL', 'http://langflow.test/')
    monkeypatch.setattr(config, 'LANGFLOW_API_KEY', 'secret')
    real = settings.current()
    flows = {f: {'flow_id': 'flow-' + f, 'chat_input_id': 'ChatInput-abc'} for f in ai.FEATURES}
    monkeypatch.setattr(settings, 'current', lambda: dict(real, ai={'flows': flows, 'timeout_s': 30}))

    def use(text):
        fake = FakeLangflow(text)
        monkeypatch.setattr(ai, '_session', fake)
        return fake
    return use


def test_assistant_runs_on_langflow(langflow):
    answer = {'answer': 'A battery helps in the evening.', 'sources': [{'id': 'battery', 'section': '§2'}],
              'actions': [{'type': 'show_products', 'items': [{'id': 'vault-5', 'why': 'Fits'}]}, {'nope': 1}], 'suggestions': ['Book a survey']}
    fake = langflow('```json\n' + json.dumps(answer) + '\n```')
    r = client.post('/api/ai/assistant', json={'input': {'message': 'Do I need a battery?', 'page': 'shop'}, 'session_id': 'web-1'}).json()
    assert r['source'] == 'langflow'
    assert r['result']['answer'] == answer['answer'] and r['result']['actions'] == answer['actions'][:1]
    call = fake.calls[0]
    assert call['url'] == 'http://langflow.test/api/v1/run/flow-assistant'
    assert call['headers'] == {'x-api-key': 'secret'}
    assert json.loads(call['json']['input_value'])['message'] == 'Do I need a battery?'
    assert call['json']['session_id'] == 'web-1' and call['json']['input_type'] == 'chat'
    assert client.get('/api/ai/status').json()['flows']['assistant']['mode'] == 'langflow'


def test_plain_text_answer_still_works(langflow):
    langflow('Sure, we install in Aachen.')
    r = client.post('/api/ai/assistant', json={'input': {'message': 'Aachen?'}}).json()['result']
    assert r['answer'] == 'Sure, we install in Aachen.' and r['actions'] == []


def test_file_goes_to_the_chat_input(langflow):
    fake = langflow('{"yearly_kwh": 3900, "price_per_kwh": 0.31}')
    b64 = base64.b64encode(b'jpeg bytes').decode()
    r = client.post('/api/ai/bill_reader', json={'input': {'page': 'quote'}, 'file': {'name': 'bill.jpg', 'data_b64': b64}}).json()
    assert r['result']['yearly_kwh'] == 3900
    upload, run = fake.calls
    assert upload['url'] == 'http://langflow.test/api/v1/files/upload/flow-bill_reader'
    assert upload['files']['file'] == ('bill.jpg', b'jpeg bytes')
    assert run['json']['tweaks'] == {'ChatInput-abc': {'files': 'f/2026-12-04_bill.jpg', 'input_value': run['json']['input_value']}}


def test_langflow_errors_are_reported(langflow, monkeypatch):
    fake = langflow('{}')
    import requests

    def down(*a, **k):
        raise requests.ConnectionError('refused')
    monkeypatch.setattr(fake, 'post', down)
    r = client.post('/api/ai/support_triage', json={'input': {'subject': 'x'}})
    assert r.status_code == 502 and 'not available' in r.json()['error']
