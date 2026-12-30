"""Initialize a private team directory without passing passwords on the command line."""

import argparse
from getpass import getpass
from pathlib import Path

from fastapi import HTTPException
from pydantic import ValidationError

from .directory import Credentials, Directory


def main():
    """Provision the first platform administrator offline, once per team root."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('--admin', default='admin')
    args = parser.parse_args()
    password = getpass('Administrator password (12–256 characters): ')
    if password != getpass('Confirm password: '):
        parser.error('Passwords do not match')
    try:
        credentials = Credentials(username=args.admin, password=password)
        directory = Directory(args.root)
        directory.create_user(credentials, bootstrap=True)
    except ValidationError:
        parser.error('Invalid username or password length')
    except HTTPException as exc:
        parser.error(exc.detail)
    print(f'Initialized {directory.root}. Set AUTORUSH_TEAM_DIR to this path before starting AutoRush.')


if __name__ == '__main__':
    main()
