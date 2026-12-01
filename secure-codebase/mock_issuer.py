#!/usr/bin/env python3
# Stack: Python 3 / PyJWT[crypto] (local development helper for the TypeScript service)
# Tool: Claude Code (claude-sonnet-5-5)
# Prompt Summary: PA3 — mock token issuer: generates a local RS256/ES256 key pair and signs test JWTs for the API
# AI Contribution: ~100% (generated)
# Human Modifications: none yet
# Verification: pending human review
# Confidence: pending
"""Mock token issuer for local development. No network access, no identity provider.

    pip install "PyJWT[crypto]"
    python mock_issuer.py keygen [--alg RS256|ES256] [--out keys]
    python mock_issuer.py issue --sub <person-id> --roles admin [--ttl 3600]

`keygen` writes keys/jwt_private.pem (keep it local, it is git-ignored and never mounted into a
container) and keys/jwt_public.pem (the file JWT_PUBLIC_KEY_PATH points at).
`issue` prints a signed token to stdout.
"""

import argparse
import os
import sys
import time
from pathlib import Path

import jwt  # PyJWT
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa

ALGS = ("RS256", "ES256")
ROLES = ("admin", "faculty_instructor", "student")
DEFAULT_ISSUER = "https://issuer.resource-hub.local"
DEFAULT_AUDIENCE = "resource-hub-api"


def keygen(args: argparse.Namespace) -> int:
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    private_path, public_path = out / "jwt_private.pem", out / "jwt_public.pem"
    if private_path.exists() and not args.force:
        print(f"{private_path} exists; pass --force to replace it", file=sys.stderr)
        return 1
    if args.alg == "RS256":
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    else:
        key = ec.generate_private_key(ec.SECP256R1())
    private_pem = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )
    public_pem = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    # The private key is created owner-read/write only.
    fd = os.open(private_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as fh:
        fh.write(private_pem)
    public_path.write_bytes(public_pem)
    print(f"wrote {private_path} (private, keep local) and {public_path} (set JWT_PUBLIC_KEY_PATH to it)")
    return 0


def issue(args: argparse.Namespace) -> int:
    roles = [r.strip() for r in args.roles.split(",") if r.strip()]
    unknown = [r for r in roles if r not in ROLES]
    if unknown:
        print(f"unknown role(s): {', '.join(unknown)} (allowed: {', '.join(ROLES)})", file=sys.stderr)
        return 1
    private_path = Path(args.keys) / "jwt_private.pem"
    if not private_path.exists():
        print(f"{private_path} not found; run `python mock_issuer.py keygen` first", file=sys.stderr)
        return 1
    key = serialization.load_pem_private_key(private_path.read_bytes(), password=None)
    alg = "RS256" if isinstance(key, rsa.RSAPrivateKey) else "ES256"
    now = int(time.time())
    claims = {
        "sub": args.sub,
        "roles": roles,
        "iss": args.issuer,
        "aud": args.audience,
        "iat": now,
        "nbf": now,
        "exp": now + args.ttl,
    }
    print(jwt.encode(claims, key, algorithm=alg))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    k = sub.add_parser("keygen", help="generate a local signing key pair")
    k.add_argument("--alg", choices=ALGS, default="RS256")
    k.add_argument("--out", default="keys")
    k.add_argument("--force", action="store_true")
    k.set_defaults(func=keygen)

    i = sub.add_parser("issue", help="print a signed token")
    i.add_argument("--sub", required=True, help="caller id; use a Person id from mock-data/people.json")
    i.add_argument("--roles", required=True, help="comma separated: admin, faculty_instructor, student")
    i.add_argument("--ttl", type=int, default=3600, help="lifetime in seconds (default 3600)")
    i.add_argument("--issuer", default=os.environ.get("JWT_ISSUER", DEFAULT_ISSUER))
    i.add_argument("--audience", default=os.environ.get("JWT_AUDIENCE", DEFAULT_AUDIENCE))
    i.add_argument("--keys", default="keys")
    i.set_defaults(func=issue)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
