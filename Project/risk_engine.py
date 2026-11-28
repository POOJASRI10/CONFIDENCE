"""Transparent demo risk engine. Uses synthetic data and heuristic signals only."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from datetime import datetime, timezone
from math import isfinite

PORT = 8001
VELOCITY_WINDOW_MS = 60 * 60 * 1000


def velocity_signals(app, applications, now, skip_missing_ip=False):
    """Return the velocity portion of the existing /score heuristic."""
    recent = [x for x in applications if now - x.get('submittedAt', 0) <= VELOCITY_WINDOW_MS]
    same_device = [x for x in recent if x.get('deviceId') == app.get('deviceId')]
    network_available = not skip_missing_ip or bool(str(app.get('ip') or '').strip())
    same_ip = [x for x in recent if x.get('ip') == app.get('ip')] if network_available else []
    device_points = min(35, 15 + 5 * (len(same_device) - 3)) if len(same_device) >= 3 else 0
    network_points = 15 if len(same_ip) >= 4 else 0
    reasons = []
    if device_points:
        reasons.append(f"{len(same_device)} applications from this device in the last hour")
    if network_points:
        reasons.append(f"{len(same_ip)} applications share this network address in the last hour")
    return {
        'device_count': len(same_device),
        'network_count': len(same_ip) if network_available else None,
        'device_signal': min(1, len(same_device) / 5),
        'network_signal': min(1, len(same_ip) / 6) if network_available else None,
        'device_points': device_points,
        'network_points': network_points,
        'network_available': network_available,
        'reasons': reasons,
    }


def velocity(payload, now=None):
    """Evaluate one application using only submitted, non-PII velocity fields."""
    if not isinstance(payload, dict):
        raise ValueError('Expected a JSON object')
    applications = payload.get('applications')
    application_id = payload.get('applicationId')
    if not isinstance(applications, list) or not applications:
        raise ValueError('applications must be a non-empty array')
    if not isinstance(application_id, str) or not application_id.strip():
        raise ValueError('applicationId is required')
    for app in applications:
        if not isinstance(app, dict):
            raise ValueError('Each application must be an object')
        submitted_at = app.get('submittedAt')
        if isinstance(submitted_at, bool) or not isinstance(submitted_at, (int, float)) or not isfinite(submitted_at):
            raise ValueError('Each application requires a numeric submittedAt in milliseconds')
    matches = [app for app in applications if app.get('id') == application_id]
    if len(matches) != 1:
        raise ValueError('applicationId must identify exactly one application')
    app = matches[0]
    if not isinstance(app.get('deviceId'), str) or not app['deviceId'].strip():
        raise ValueError('The evaluated application requires deviceId')
    if app.get('ip') is not None and not isinstance(app['ip'], str):
        raise ValueError('ip must be a string when supplied')
    evaluated_at = datetime.now(timezone.utc).timestamp() * 1000 if now is None else now
    measured = velocity_signals(app, applications, evaluated_at, skip_missing_ip=True)
    network_available = measured['network_available']
    return {
        'applicationId': application_id,
        'window': {'durationMs': VELOCITY_WINDOW_MS, 'evaluatedAt': evaluated_at},
        'counts': {
            'sameDevice': {'available': True, 'value': measured['device_count']},
            'sameIp': {'available': network_available, 'value': measured['network_count']},
        },
        'signals': {
            'device_velocity': {'available': True, 'value': measured['device_signal']},
            'network_velocity': {'available': network_available, 'value': measured['network_signal']},
        },
        'riskPoints': {
            'device': measured['device_points'],
            'network': measured['network_points'],
            'total': measured['device_points'] + measured['network_points'],
        },
        'reasons': measured['reasons'],
    }

def score(applications):
    now = datetime.now(timezone.utc).timestamp() * 1000
    result = []
    for app in applications:
        reasons, signals = [], {}
        measured = velocity_signals(app, applications, now)
        score_value = measured['device_points'] + measured['network_points']
        reasons.extend(measured['reasons'])
        signals['device_velocity'] = measured['device_signal']
        signals['network_velocity'] = measured['network_signal']
        if app.get('docTamper'):
            score_value += 25; reasons.append('Document image has a demo tampering indicator')
        if app.get('idName','').strip().lower() != app.get('name','').strip().lower():
            score_value += 20; reasons.append('Name does not match between application and ID')
        if app.get('idDob') != app.get('enteredDob'):
            score_value += 15; reasons.append('Date of birth does not match')
        face = float(app.get('faceMatch', 1)); media = float(app.get('mediaRisk', 0))
        if face < .75: score_value += 20; reasons.append('Face-match confidence is low')
        elif face < .85: score_value += 10; reasons.append('Face-match confidence needs a closer look')
        if media >= .7: score_value += 25; reasons.append('Selfie/video has a high replay or manipulation risk score')
        elif media >= .4: score_value += 12; reasons.append('Selfie/video needs a fresh capture')
        signals.update({'document_tamper':1 if app.get('docTamper') else 0,'face_match':face,'media_risk':media})
        score_value = min(100, score_value)
        decision = 'approve' if score_value < 25 else ('re-verify' if score_value < 50 and media >= .4 else ('review' if score_value < 70 else 'review'))
        if not reasons: reasons = ['No elevated demo risk signals found']
        result.append({**app,'riskScore':score_value,'decision':decision,'reasons':reasons,'signals':signals})
    return {'applications':result,'summary':{'total':len(result),'review':sum(a['status']=='pending' and a['decision']=='review' for a in result),'approved':sum(a['status']=='approved' for a in result),'reverify':sum(a['status']=='pending' and a['decision']=='re-verify' for a in result),'highRisk':sum(a['riskScore']>=50 and a['status']=='pending' for a in result)}}

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/health': return self.reply(200, {'status':'ok','engine':'volecity-demo-heuristics'})
        self.reply(404, {'error':'not found'})
    def do_POST(self):
        if self.path not in ('/score', '/velocity'): return self.reply(404, {'error':'not found'})
        token = os.environ.get('VELOCITY_SERVICE_TOKEN')
        if self.path == '/velocity' and token and self.headers.get('X-Velocity-Token') != token:
            return self.reply(403, {'error': 'Forbidden'})
        try:
            payload=json.loads(self.rfile.read(int(self.headers.get('Content-Length',0))))
            if self.path == '/velocity':
                self.reply(200, velocity(payload))
            else:
                self.reply(200,score(payload.get('applications',[])))
        except Exception as exc: self.reply(400,{'error':str(exc)})
    def reply(self,status,data):
        body=json.dumps(data).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
    def log_message(self,*args): pass

if __name__ == '__main__':
    print(f'Volecity risk engine listening on http://127.0.0.1:{PORT}')
    HTTPServer(('127.0.0.1',PORT),Handler).serve_forever()
