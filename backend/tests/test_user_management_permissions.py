"""Account management rights are broad for admins; owner identity remains protected."""
import pytest

from tests.conftest import PASSWORD


@pytest.mark.parametrize('body', [
    {'name': 'Changed'}, {'email': 'changed@t.local'}, {'role': 'viewer'},
    {'active': False}, {'all_clients': False}, {'client_ids': []},
    {'grants': ['alerts.read']}, {'denied': ['admin.users']},
])
def test_admin_cannot_edit_owner(admin, superadmin, body):
    uid = superadmin.get('/api/auth/me').json()['id']
    assert admin.patch(f'/api/admin/users/{uid}', body).status_code == 403
    assert superadmin.get('/api/auth/me').status_code == 200


def test_admin_cannot_reset_provision_or_sign_out_owner(admin, superadmin):
    uid = superadmin.get('/api/auth/me').json()['id']
    for action in ('password', 'provision'):
        assert admin.post(f'/api/admin/users/{uid}/{action}', {'password': PASSWORD}).status_code == 403
    assert admin.post(f'/api/admin/users/{uid}/revoke-sessions').status_code == 403
    token = superadmin.post('/api/tokens', {'name': 'Owner token', 'scopes': ['alerts.read']}).json()['id']
    assert admin.delete(f'/api/tokens/{token}').status_code == 403
    assert not next(t for t in superadmin.get('/api/tokens').json() if t['id'] == token)['revoked']


def test_lower_roles_cannot_manage_users(make_session, admin):
    actor = make_session('l2@t.local', 'l2')
    target = make_session('viewer@t.local', 'viewer')
    uid = target.get('/api/auth/me').json()['id']
    assert actor.patch(f'/api/admin/users/{uid}', {'name': 'Changed'}).status_code == 403
    assert actor.post(f'/api/admin/users/{uid}/password', {'password': PASSWORD}).status_code == 403
    assert actor.post('/api/admin/users', {'email': 'new@t.local', 'password': PASSWORD}).status_code == 403


def test_admin_changes_permissions_and_email_revokes_target_session(admin, make_session):
    target = make_session('viewer@t.local', 'viewer')
    uid = target.get('/api/auth/me').json()['id']
    r = admin.patch(f'/api/admin/users/{uid}', {'email': 'new@t.local', 'name': 'New Name', 'grants': ['alerts.triage'], 'all_clients': False})
    assert r.status_code == 200, r.text
    assert r.json()['email'] == 'new@t.local' and r.json()['grants'] == ['alerts.triage']
    assert target.get('/api/auth/me').status_code == 401


def test_email_collision_does_not_change_account(admin, make_session):
    target = make_session('viewer@t.local', 'viewer')
    uid = target.get('/api/auth/me').json()['id']
    email = admin.get('/api/auth/me').json()['email']
    assert admin.patch(f'/api/admin/users/{uid}', {'email': email}).status_code == 409
    assert target.get('/api/auth/me').json()['email'] == 'viewer@t.local'


def test_only_configured_primary_can_manage_other_superadmins(make_session, monkeypatch):
    from app.config import get_settings

    primary = make_session('primary@t.local', 'superadmin')
    peer = make_session('peer@t.local', 'superadmin')
    outsider = make_session('outsider@t.local', 'superadmin')
    primary_id = primary.get('/api/auth/me').json()['id']
    peer_id = peer.get('/api/auth/me').json()['id']
    outsider_id = outsider.get('/api/auth/me').json()['id']
    monkeypatch.setattr(get_settings(), 'primary_superadmin_subject', 'dev:primary@t.local')

    assert primary.get('/api/auth/me').json()['is_primary_superadmin']
    assert not peer.get('/api/auth/me').json()['is_primary_superadmin']
    entries = {u['id']: u for u in primary.get('/api/admin/users').json()}
    assert entries[primary_id]['is_primary_superadmin']
    assert not entries[peer_id]['is_primary_superadmin']
    for target_id in (primary_id, outsider_id):
        assert peer.patch(f'/api/admin/users/{target_id}', {'active': False}).status_code == 403
        assert peer.delete(f'/api/admin/users/{target_id}').status_code == 403
        assert peer.post(f'/api/admin/users/{target_id}/revoke-sessions', {}).status_code == 403
    assert primary.patch(f'/api/admin/users/{peer_id}', {'name': 'Updated peer'}).json()['name'] == 'Updated peer'
    assert primary.delete(f'/api/admin/users/{primary_id}').status_code == 403
    assert primary.delete(f'/api/admin/users/{peer_id}').status_code == 200
    assert peer.get('/api/auth/me').status_code == 401


def test_superadmins_can_manage_each_other_when_no_primary_configured(make_session):
    sa1 = make_session('sa1@t.local', 'superadmin')
    sa2 = make_session('sa2@t.local', 'superadmin')
    sa2_id = sa2.get('/api/auth/me').json()['id']
    assert sa1.patch(f'/api/admin/users/{sa2_id}', {'name': 'Renamed'}).status_code == 200
    assert sa1.patch(f'/api/admin/users/{sa2_id}', {'name': 'Renamed'}).json()['name'] == 'Renamed'


def test_configured_subject_without_superadmin_role_grants_no_privilege(make_session, monkeypatch):
    from app.config import get_settings

    designated = make_session('designated@t.local', 'admin')
    peer = make_session('protected-peer@t.local', 'superadmin')
    peer_id = peer.get('/api/auth/me').json()['id']
    monkeypatch.setattr(get_settings(), 'primary_superadmin_subject', 'dev:designated@t.local')
    assert not designated.get('/api/auth/me').json()['is_primary_superadmin']
    assert designated.delete(f'/api/admin/users/{peer_id}').status_code == 403
