"""Root-only enrollment. Read from a private prompt or stdin. Never log the password."""
from argon2 import PasswordHasher
from getpass import getpass
import os
from pathlib import Path
import sys
import tempfile

if os.getuid() != 0:
    sys.exit("Run as root")
if sys.stdin.isatty():
    password = getpass("New manual browser password: ")
    if getpass("Confirm: ") != password:
        sys.exit("Passwords differ")
else:
    password = sys.stdin.read().rstrip("\r\n")
if not 12 <= len(password) <= 256:
    sys.exit("Choose between 12 and 256 characters")
digest = PasswordHasher().hash(password)
del password
with tempfile.NamedTemporaryFile(mode="w", dir="/etc", delete=False) as tmp:
    tmp.write(digest)
Path(tmp.name).replace("/etc/t3-manual-browser.secret")
