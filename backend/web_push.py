"""Send a single encrypted Web Push notification (RFC 8291 and RFC 8292)."""

from base64 import urlsafe_b64decode, urlsafe_b64encode
from datetime import UTC, datetime
import json
import os
import struct
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
import jwt


def encode_key(data):
    return urlsafe_b64encode(data).rstrip(b'=').decode('ascii')


def decode_key(data):
    return urlsafe_b64decode(data + '=' * (-len(data) % 4))


def public_bytes(key):
    return key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def validate_subscription(value):
    if not isinstance(value, dict) or set(value) - {'endpoint', 'keys', 'expirationTime'}:
        raise ValueError('Invalid push subscription')
    endpoint = value.get('endpoint')
    keys = value.get('keys')
    if not isinstance(endpoint, str) or len(endpoint) > 2048 or not isinstance(keys, dict):
        raise ValueError('Invalid push subscription')
    url = urlsplit(endpoint)
    host = url.hostname or ''
    allowed = host in ('fcm.googleapis.com', 'updates.push.services.mozilla.com') or host.endswith('.push.apple.com')
    if (url.scheme != 'https' or not allowed or url.netloc != host or not url.path.startswith('/')
            or url.fragment or any(ord(c) <= 32 or not c.isascii() for c in endpoint)):
        raise ValueError('Unsupported push endpoint')
    try:
        client, auth = (decode_key(keys[name]) for name in ('p256dh', 'auth'))
        if len(auth) != 16 or len(client) != 65 or client[0] != 4:
            raise ValueError('Invalid push key size')
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), client)
    except (AttributeError, KeyError, TypeError, ValueError) as error:
        raise ValueError('Invalid push keys') from error
    return dict(endpoint=endpoint, keys=dict(p256dh=encode_key(client), auth=encode_key(auth)))


def encrypt(payload, client, auth, sender, salt):
    """RFC 8291 single-record aes128gcm encoding."""
    server = public_bytes(sender.public_key())
    remote = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), client)
    shared = sender.exchange(ec.ECDH(), remote)
    info = b'WebPush: info\0' + client + server
    key_material = HKDF(hashes.SHA256(), 32, auth, info).derive(shared)
    key = HKDF(hashes.SHA256(), 16, salt, b'Content-Encoding: aes128gcm\0').derive(key_material)
    nonce = HKDF(hashes.SHA256(), 12, salt, b'Content-Encoding: nonce\0').derive(key_material)
    return salt + struct.pack('!IB', 4096, len(server)) + server + AESGCM(key).encrypt(nonce, payload + b'\x02', None)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class WebPush:
    def __init__(self, private, subject=None):
        self.private = private
        self.public_key = encode_key(public_bytes(private.public_key()))
        self.subject = subject

    def send(self, subscription, payload):
        subscription = validate_subscription(subscription)
        endpoint, keys = subscription['endpoint'], subscription['keys']
        url = urlsplit(endpoint)
        claims = dict(aud=f'{url.scheme}://{url.netloc}', exp=int(datetime.now(UTC).timestamp()) + 3600)
        if self.subject:
            claims['sub'] = self.subject
        token = jwt.encode(claims, self.private, algorithm='ES256')
        data = json.dumps(payload, separators=(',', ':')).encode()
        if len(data) > 3993:
            raise ValueError('Notification payload too large')
        encrypted = encrypt(data, decode_key(keys['p256dh']), decode_key(keys['auth']),
                            ec.generate_private_key(ec.SECP256R1()), os.urandom(16))
        request = Request(endpoint, data=encrypted, method='POST', headers={
            'Authorization': f'vapid t={token}, k={self.public_key}',
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            'TTL': '3600',
            'Urgency': 'normal',
        })
        try:
            with build_opener(NoRedirect).open(request, timeout=8) as response:
                return response.status
        except HTTPError as error:
            with error:
                return error.code
