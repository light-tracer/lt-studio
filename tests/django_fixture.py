"""One disposable Django process for the cross-repo Electron smoke test."""
from importlib import import_module
from io import BytesIO
from types import SimpleNamespace
import json
import os
import sys
from pathlib import Path
from wsgiref.simple_server import make_server

backend, tmp = map(Path, sys.argv[1:])
sys.path.insert(0, str(backend))
os.environ['DJANGO_SETTINGS_MODULE'] = 'lighttracer.settings_test'
import django
from django.conf import settings
settings.DATABASES['default']['NAME'] = str(tmp / 'fixture.sqlite3')
settings.MEDIA_ROOT = settings.LOCAL_STORAGE_ROOT = str(tmp / 'media')
settings.DEBUG = True
django.setup()
from django.apps import apps
from django.contrib.auth.models import Group
from django.db import connection
from django.core.management import call_command
from django.core.wsgi import get_wsgi_application
from django.contrib.staticfiles.handlers import StaticFilesHandler
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client
from PIL import Image as Picture
from lighttracer.dash.studio_auth import start_session
from lighttracer.dash.models import Image, Post, User
call_command('migrate', run_syncdb=True, verbosity=0)
# settings_test skips dash data migrations.
groups = import_module('lighttracer.dash.migrations.0071_blog_groups')
groups.create_blog_groups(apps, SimpleNamespace(connection=connection))
user = User.objects.create_user(username='studio-test', email='studio@example.test')
user.groups.add(Group.objects.get(name='Blog Publishers'))
peer = User.objects.create_user(username='peer-test', email='peer@example.test')
peer.groups.add(Group.objects.get(name='Blog Editors'))
browser = Client()
browser.force_login(user)
post = Post.objects.create(slug='studio-workspace', title='Studio workspace',
                           contents=Path('tests/editor.html').read_text(), is_draft=False)
for order, (name, color) in enumerate((('ring', 'gold'), ('watch', 'navy'), ('lamp', 'teal')), start=1):
    data = BytesIO()
    Picture.new('RGB', (1200, 800), color).save(data, 'PNG')
    Image.objects.create(name=name, alt=name, additional_param='lg_%d' % order,
                         image=SimpleUploadedFile(name + '.png', data.getvalue(), 'image/png'))
server = make_server('127.0.0.1', 0, StaticFilesHandler(get_wsgi_application()))
print(json.dumps(dict(url='http://127.0.0.1:%d' % server.server_port,
                      peer=start_session(peer)['access_token'],
                      publisher=start_session(user)['access_token'],session=browser.cookies['sessionid'].value)), flush=True)
server.serve_forever()
