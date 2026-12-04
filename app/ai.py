'''AI features, run by Langflow flows.

Each feature has one flow. The app sends the flow a JSON object as its chat input and expects a JSON object
back (docs/langflow-flows.md describes both for every flow). Which flow runs which feature is set in
data/ai.json; the Langflow address and API key come from SOLAR_LANGFLOW_URL and SOLAR_LANGFLOW_API_KEY.

A feature without a flow runs in demo mode: a simple stand-in returns an answer in the same shape, so the
app works before the flows exist and every feature can be switched to Langflow on its own.
'''
import base64
import json
import re

import requests

from . import config, settings

FEATURES = ('assistant', 'bill_reader', 'photo_check', 'support_triage', 'handover_summary',
            'reply_draft', 'knowledge_gaps', 'knowledge_ingest')
FILE_FEATURES = ('bill_reader', 'photo_check')
MAX_FILE_BYTES = 8 * 1024 * 1024

_session = requests.Session()


class AIError(Exception):
    pass


def _cfg():
    ai = settings.current().get('ai') or {}
    return ai.get('flows', {}), ai.get('timeout_s', 60)


def status():
    flows, _ = _cfg()
    url = bool(config.LANGFLOW_URL)
    return {
        'langflow': {'url_set': url, 'api_key_set': bool(config.LANGFLOW_API_KEY)},
        'flows': {f: {'mode': 'langflow' if url and (flows.get(f) or {}).get('flow_id') else 'demo'} for f in FEATURES},
    }


def run(feature, payload, session_id=None, file=None):
    '''Run one AI feature. file: {"name": ..., "data_b64": ...} for the features that read a picture or PDF.'''
    if feature not in FEATURES:
        raise AIError('Unknown AI feature: {}.'.format(feature))
    if not isinstance(payload, dict):
        raise AIError('The input must be a JSON object.')
    data = None
    if file:
        if feature not in FILE_FEATURES:
            raise AIError('{} does not take a file.'.format(feature))
        try:
            data = base64.b64decode(file.get('data_b64', ''), validate=True)
        except (ValueError, TypeError):
            raise AIError('The file could not be read.')
        if not data or len(data) > MAX_FILE_BYTES:
            raise AIError('The file must be between 1 byte and 8 MB.')
    flows, timeout = _cfg()
    flow = flows.get(feature) or {}
    if config.LANGFLOW_URL and flow.get('flow_id'):
        out = _langflow(flow, payload, session_id, (file.get('name') or 'upload', data) if data else None, timeout)
        return {'feature': feature, 'source': 'langflow', 'result': _shape(feature, out)}
    return {'feature': feature, 'source': 'demo', 'result': _shape(feature, DEMO[feature](payload, bool(data)))}


# ---------------------------------------------------------------- Langflow

def _langflow(flow, payload, session_id, file, timeout):
    base = config.LANGFLOW_URL.rstrip('/')
    headers = {'x-api-key': config.LANGFLOW_API_KEY} if config.LANGFLOW_API_KEY else {}
    text = json.dumps(payload, ensure_ascii=False)
    body = {'input_value': text, 'input_type': 'chat', 'output_type': 'chat'}
    if session_id:
        body['session_id'] = str(session_id)[:100]
    try:
        if file:
            if not flow.get('chat_input_id'):
                raise AIError('Set chat_input_id for this flow in data/ai.json, so the file can be passed to it.')
            up = _session.post('{}/api/v1/files/upload/{}'.format(base, flow['flow_id']), headers=headers,
                               files={'file': file}, timeout=timeout)
            up.raise_for_status()
            body['tweaks'] = {flow['chat_input_id']: {'files': up.json()['file_path'], 'input_value': text}}
        r = _session.post('{}/api/v1/run/{}'.format(base, flow['flow_id']), json=body, headers=headers, timeout=timeout)
        r.raise_for_status()
        return _parse(_message_text(r.json()))
    except AIError:
        raise
    except requests.Timeout:
        raise AIError('The AI took too long to answer.')
    except (requests.RequestException, ValueError, KeyError) as e:
        raise AIError('The AI service is not available right now ({}).'.format(type(e).__name__))


def _message_text(resp):
    '''The text of the flow's chat output.'''
    try:
        msg = resp['outputs'][0]['outputs'][0]['results']['message']
        return msg.get('text') or (msg.get('data') or {}).get('text') or ''
    except (KeyError, IndexError, TypeError):
        raise AIError('The flow returned no chat output. Does it end with a Chat Output component?')


def _parse(text):
    '''Flows answer with JSON, sometimes wrapped in ``` fences or with words around it.'''
    t = re.sub(r'^```(?:json)?\s*|\s*```$', '', (text or '').strip())
    for candidate in (t, t[t.find('{'):t.rfind('}') + 1] if '{' in t else ''):
        try:
            v = json.loads(candidate)
            if isinstance(v, dict):
                return v
        except ValueError:
            pass
    return {'text': text}   # plain text: _shape decides what to do with it


# ---------------------------------------------------------------- output shapes

def _shape(feature, out):
    '''Fill in what a flow left out, so the page never breaks on a partial answer.'''
    if feature == 'assistant':
        return {
            'answer': out.get('answer') or out.get('text') or '',
            'sources': [s for s in out.get('sources', []) if isinstance(s, dict)][:5],
            'actions': [a for a in out.get('actions', []) if isinstance(a, dict) and a.get('type')][:4],
            'suggestions': [str(s) for s in out.get('suggestions', [])][:4],
            'handover': bool(out.get('handover')),
        }
    if feature == 'reply_draft':
        out.setdefault('reply', out.get('text', ''))
        out.setdefault('needs_check', [])
    if feature == 'handover_summary':
        out.setdefault('summary', out.get('text', ''))
        try:
            out['lead_score'] = max(0, min(100, int(out.get('lead_score', 0))))
        except (TypeError, ValueError):
            out['lead_score'] = 0
    return out


# ---------------------------------------------------------------- demo stand-ins (no AI)

def _words(*parts):
    return ' '.join(str(p or '') for p in parts).lower()


def _demo_assistant(p, _):
    return {'answer': 'Demo mode: the assistant flow is not connected yet, so the page uses its built-in answers.',
            'suggestions': [], 'actions': [], 'sources': []}


def _demo_bill(p, has_file):
    return {'yearly_kwh': 4200, 'price_per_kwh': 0.32, 'currency': 'EUR', 'supplier': 'Stadtwerke (example)',
            'tariff': 'Basic household', 'period': '2025-11-01 to 2026-10-31', 'monthly_fixed_fee': 12.5,
            'confidence': 'high', 'notes': 'Demo: made-up numbers. The real flow reads them from the bill.'}


def _demo_photo(p, has_file):
    return {'what_it_shows': 'Inverter display showing error E-21', 'error_code': 'E-21',
            'likely_cause': 'Grid voltage briefly too high; the inverter restarts by itself.', 'severity': 'low',
            'safe_to_use': True, 'self_fix': 'Wait 10 minutes. If the error stays, switch the inverter off and on.',
            'needs_technician': False, 'confidence': 'medium', 'notes': 'Demo: the real flow looks at the photo.'}


TRIAGE = [  # keyword, category, urgency, technician, cause, fix
    (('fire', 'smoke', 'burn', 'spark'), 'Safety', 'urgent', True, 'Possible electrical fault.',
     'Switch off the inverter and the solar isolator now, keep away, and call us. If there is fire, call 112.'),
    (('water', 'leak', 'wet'), 'Roof or water', 'high', True, 'Water getting in at a roof fixing or cable entry.',
     'Keep the area dry and do not touch wet electrical parts. A technician will check the fixings.'),
    (('e-31', 'e31', 'insulation'), 'Inverter error', 'high', True, 'Insulation fault on a panel string.', ''),
    (('e-21', 'e21', 'voltage'), 'Inverter error', 'low', False, 'Grid voltage briefly too high.',
     'The inverter restarts by itself. If it shows the error for more than an hour, tell us.'),
    (('app', 'no data', 'wifi', 'wi-fi', 'online'), 'App or monitoring', 'low', False, 'The inverter lost its Wi-Fi connection.',
     "Restart your router, then hold the inverter's Wi-Fi button for 5 seconds. Data comes back within an hour."),
    (('battery',), 'Battery', 'normal', False, 'Battery settings or a firmware update.', ''),
    (('wallbox', 'charger', 'charging', 'car'), 'Wallbox', 'normal', False, 'Charging mode or cable.', ''),
    (('invoice', 'bill', 'payment', 'refund'), 'Billing', 'normal', False, '', ''),
    (('crack', 'broken', 'damage', 'hail'), 'Panel damage', 'high', True, 'Physical damage to a panel.', ''),
]


def _demo_triage(p, _):
    text = _words(p.get('subject'), p.get('text'), p.get('topic'), (p.get('photo_findings') or {}).get('what_it_shows'))
    for keys, cat, urg, tech, cause, fix in TRIAGE:
        if any(k in text for k in keys):
            break
    else:
        cat, urg, tech, cause, fix = p.get('topic') or 'Other', 'normal', False, '', ''
    first = (p.get('customer') or {}).get('first_name') or 'there'
    reply = 'Hi {}, thanks for letting us know. {}{}'.format(
        first, (fix + ' ') if fix else '',
        'A technician will contact you within 24 hours to arrange a visit.' if tech else 'We will look into it and get back to you within one working day.')
    return {'category': cat, 'urgency': urg, 'needs_technician': tech, 'likely_cause': cause, 'self_fix': fix,
            'first_reply': reply, 'tags': [cat.lower()]}


def _demo_handover(p, _):
    asked = [m.get('text', '') for m in p.get('transcript', []) if m.get('from') == 'customer'][-3:]
    c, quote, screen = p.get('customer') or {}, p.get('quote') or {}, p.get('on_screen') or {}
    t = _words(*asked)
    intent = 'support' if any(k in t for k in ('broken', 'error', 'output', 'reschedule', 'app', 'invoice')) else \
        'buy' if any(k in t for k in ('quote', 'price', 'survey', 'battery', 'buy', 'offer', 'discount')) or quote.get('total') else 'info'
    score = 0 if intent != 'buy' else min(95, 40 + (25 if screen.get('address') else 0) + (20 if quote.get('total') else 0) + 10 * len(asked))
    parts = ['Existing customer {}.'.format(c['name']) if c.get('name') else 'New visitor.']
    if screen.get('address'):
        parts.append('Checked {}: {} kWp, payback {} years.'.format(screen['address'], screen.get('kwp'), screen.get('payback_years')))
    if quote.get('total'):
        parts.append('Quote: {} package, {} kWp, EUR {}.'.format(quote.get('package'), quote.get('kwp'), quote.get('total')))
    if asked:
        parts.append('Asked: ' + '; '.join(asked) + '.')
    nxt = {'buy': 'Call within the hour and offer a roof survey this week.', 'support': 'Check the system remotely, then reply.',
           'info': 'Answer the question; no sales follow-up needed.'}[intent]
    return {'summary': ' '.join(parts), 'intent': intent, 'lead_score': score, 'next_step': nxt,
            'urgency': 'high' if intent == 'buy' and score >= 70 else 'normal'}


def _demo_reply(p, _):
    name = ((p.get('customer') or {}).get('name') or 'there').split(' ')[0]
    kind = p.get('type', '')
    body = {'Sales': "thanks for your interest! I've looked at your details. An engineer could visit on Thursday morning "
                     "to check the roof and give you a fixed price. Would that suit you?",
            'Support': "sorry about the trouble. I've booked a technician for Thursday between 8:00 and 12:00 to look at this. "
                       "You don't need to do anything before then."}.get(kind, "thanks for your question. I've checked with our team and will get back to you today.")
    return {'reply': 'Hi {}, {}\n\nBest regards,\n{}'.format(name, body, p.get('staff_name') or 'Sunlane team'),
            'needs_check': ['Check the visit date in the planner before sending.'] if kind else []}


def _demo_gaps(p, _):
    groups = {}
    for q in p.get('questions', []):
        text = q.get('q', '')
        key = 'Service area' if re.search(r'belgium|netherlands|country|area|work in', text, re.I) else \
            'Moving house' if re.search(r'move|moving|take .* with', text, re.I) else \
            'Battery safety' if re.search(r'safe|fire|wooden', text, re.I) else text[:40]
        g = groups.setdefault(key, {'topic': key, 'questions': [], 'count': 0})
        g['questions'].append(text)
        g['count'] += int(q.get('count', 1))
    drafts = {'Service area': ('Where we install', 'We install in Germany and, near the border, in the Netherlands and Belgium. Enter your address in the solar check to see if we cover it.'),
              'Moving house': ('Moving house with a solar system', 'The panels normally stay with the house: moving them costs more than they are worth. We transfer the warranty and the app to the new owner for free.'),
              'Battery safety': ('Is a home battery safe?', 'Our batteries use LFP cells, which do not catch fire easily, and have a fire-safety certificate. In wooden houses we fit them on a non-combustible wall plate.')}
    out = []
    for g in sorted(groups.values(), key=lambda g: -g['count']):
        title, answer = drafts.get(g['topic'], (g['topic'], 'Draft needed: no document covers this yet.'))
        out.append(dict(g, draft_title=title, draft_answer=answer, suggested_category='Before you buy'))
    return {'groups': out}


def _demo_ingest(p, _):
    words = len(str(p.get('text', '')).split())
    return {'status': 'indexed', 'chunks': max(1, words // 120 + 1), 'id': p.get('id')}


DEMO = {'assistant': _demo_assistant, 'bill_reader': _demo_bill, 'photo_check': _demo_photo, 'support_triage': _demo_triage,
        'handover_summary': _demo_handover, 'reply_draft': _demo_reply, 'knowledge_gaps': _demo_gaps, 'knowledge_ingest': _demo_ingest}
