import copy
import gzip
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

from scripts.audit.prepare_individual_datasets import individual_records
from scripts.catalog.build_individual_catalog import build, can_open_scene, hf_url, identity
from scripts.catalog.scene_qualification import (MODEL_CHECKS, LAUNCH_ASSETS, launch_manifest_asset,
    native_evidence, native_launch_manifest, native_scene_reviews, qualified_evidence, source_snapshot, verified_scene_reviews)
from scripts.catalog.scene_photos import apply_photo_evidence, native_photo_assets, photo_scene_reviews


class SceneCoverageTests(unittest.TestCase):
    def setUp(self):
        self.entry = {'sourceId': 'hf:owner/data', 'provider': 'huggingface', 'access': 'public',
                      'facts': [{'label': 'Pinned revision', 'value': 'a' * 40}]}
        self.files = {'cameras': 'capture/sparse/0/cameras.bin', 'images': 'capture/sparse/0/images.bin'}
        self.model = ['capture/sparse/0', self.files, 1, 35, 0, 'not_checked', '2026-10-19',
                      {'cameraRecordChecked': True, 'poseRecordChecked': True, 'pointFileAbsentChecked': True}]

    def native(self, model=None):
        policy = {'schemaVersion': 1, 'sources': [{'sourceId': self.entry['sourceId'], 'revision': 'a' * 40, 'models': [model or self.model]}]}
        return next(iter(native_scene_reviews({'entries': [self.entry]}, policy).values()))

    def test_camera_only_models_qualify_with_checked_point_absence(self):
        review = self.native()
        row = ['cameras', self.model[0], self.files, None]
        proof, format_ = native_evidence(self.entry, row, 'a' * 40, review, hf_url)
        self.assertTrue(can_open_scene(self.entry, row, proof))
        self.assertEqual(proof['sceneCompatibility']['points'], 0)
        self.assertEqual(format_, 'COLMAP cameras and poses')
        self.assertNotIn('sceneValidation', proof)
        self.assertNotIn('point-file headers checked', proof['summary'])
        for change in ('absent', 'nonzero'):
            broken = copy.deepcopy(self.model)
            if change == 'absent':
                broken[7].pop('pointFileAbsentChecked')
            else:
                broken[4] = 1
            with self.subTest(change), self.assertRaises(ValueError):
                self.native(broken)

    def test_native_photo_prefix_manifest_keeps_exact_files_and_registered_names(self):
        review = self.native()
        review['imagePrefix'] = {'path': 'capture/images', 'registeredName': 'a.jpg', 'samplePath': 'capture/images/a.jpg',
                                'samplePrefixSha256': 'c' * 64, 'browserRead': True, 'dimensionsMatch': True, 'orientation': 1}
        manifest = native_launch_manifest(self.entry, review, hf_url)
        self.assertNotIn('points3D', manifest['files'])
        self.assertEqual(manifest['imagesPath'], hf_url(self.entry, 'a' * 40, 'capture/images') + '/')
        self.assertEqual(manifest['baseUrl'], LAUNCH_ASSETS)
        name, body = launch_manifest_asset(manifest)
        self.assertEqual(json.loads(body), manifest)
        proof, _ = native_evidence(self.entry, ['cameras', self.model[0], self.files, None], 'a' * 40, review, hf_url)
        self.assertIn(LAUNCH_ASSETS.replace(':', '%3A').replace('/', '%2F'), proof['viewerUrl'])
        self.assertTrue(proof['viewerUrl'].endswith(name))
        for field, value in [('path', '../images'), ('samplePath', 'other/a.jpg'), ('orientation', 6), ('dimensionsMatch', False)]:
            broken = copy.deepcopy(review); broken['imagePrefix'][field] = value
            with self.subTest(field), self.assertRaises(ValueError):
                native_launch_manifest(self.entry, broken, hf_url)

    def test_unresolved_photos_can_be_skipped_without_changing_native_files(self):
        model = copy.deepcopy(self.model)
        model[5] = 'unresolved'
        model[7]['skipImages'] = True
        review = self.native(model)
        manifest = native_launch_manifest(self.entry, review, hf_url)
        self.assertTrue(manifest['skipImages'])
        self.assertEqual(manifest['images'], [])
        self.assertEqual(manifest['masks'], [])
        self.assertEqual(manifest['splats'], [])
        self.assertNotIn('imagesPath', manifest)
        self.assertEqual(manifest['files'], {role: hf_url(self.entry, 'a' * 40, path) for role, path in self.files.items()})
        proof, _ = native_evidence(self.entry, ['cameras', model[0], self.files, None], 'a' * 40, review, hf_url)
        self.assertIn(launch_manifest_asset(manifest)[0], proof['viewerUrl'])
        self.assertEqual(proof['photoAvailability'], 'unresolved')

    def test_skipping_photos_cannot_conflict_with_a_checked_prefix_or_photo_status(self):
        for change in ('value', 'status', 'prefix'):
            model = copy.deepcopy(self.model)
            model[5] = 'unresolved'
            model[7]['skipImages'] = True
            if change == 'value':
                model[7]['skipImages'] = 'true'
            elif change == 'status':
                model[5] = 'sample_checked'
            else:
                model[7]['imagePrefix'] = {'path': 'capture/images'}
            with self.subTest(change), self.assertRaisesRegex(ValueError, 'unresolved photo review'):
                self.native(model)

    def downsample_policy(self):
        self.model[5] = 'unresolved'
        self.model[7]['skipImages'] = True
        name, _ = launch_manifest_asset(native_launch_manifest(self.entry, self.native(), hf_url))
        audit = {'status': 'sample_checked', 'policy': 'exact_registered_sample', 'listingComplete': True,
                 'checkedAt': '2026-10-19', 'summary': 'A decoded sample matches the declared downsample.',
                 'sceneRoot': 'capture/images_2', 'sampleRegisteredName': 'a.jpg', 'samplePath': 'capture/images_2/a.jpg',
                 'samplePixels': 'decoded', 'sampleBrowserRead': True, 'samplePrefixSha256': 'a' * 64, 'sampleSha256': 'b' * 64,
                 'sampleWidth': 979, 'sampleHeight': 543, 'sampleDimensionsMatch': False,
                 'sampleCalibration': {'width': 1958, 'height': 1085, 'sha256': 'c' * 64},
                 'nameCheck': {'registered': 35, 'matched': 35, 'missing': 0, 'ambiguous': 0},
                 'downsample': {'factor': 2, 'orientation': 1, 'metadataPath': 'capture/nb-info.json',
                                'metadataSha256': 'd' * 64, 'registeredNamesSha256': 'e' * 64,
                                'originalManifestSha256': name.split('.')[0]}}
        scene = {'kind': 'cameras', 'path': self.model[0], 'files': self.files, 'audit': audit}
        return {'schemaVersion': 1, 'coverage': 'all_published_scenes', 'sources': [
            {'sourceId': self.entry['sourceId'], 'revision': 'a' * 40, 'scenes': [scene]}]}

    def test_clean_generation_retains_skipped_launch_and_routes_only_the_card_to_downsampled_photos(self):
        self.entry.update(id='hf-owner-data-0123456789ab', title='Scenes', license='cc0',
                          sourceUrl='https://huggingface.co/datasets/owner/data', status='audited_header_checked')
        photos = self.downsample_policy()
        source = photos['sources'][0]
        scene = source['scenes'][0]
        row = [scene['kind'], scene['path'], scene['files'], None]
        original = native_launch_manifest(self.entry, self.native(), hf_url)
        old_name, old_bytes = launch_manifest_asset(original)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            data = root / 'data'
            (data / 'individual-datasets').mkdir(parents=True)

            def save(path, obj):
                body = json.dumps(obj).encode()
                if path.endswith('.gz'):
                    body = gzip.compress(body)
                (data / path).write_bytes(body)
                return body

            pinned = {'sourceId': source['sourceId'], 'revision': source['revision']}
            policy = {'schemaVersion': 1, 'checkedAt': '2026-10-19'}
            viewer = {'viewerVersion': '0.25.0', 'viewerCommit': 'a' * 40}
            save('catalog.json', {'entries': [self.entry]})
            filename = self.entry['id'] + '.json.gz'
            body = save('individual-datasets/' + filename, {**pinned, 'datasetId': self.entry['id'],
                        'items': [row], 'listingComplete': True})
            save('individual-datasets.json', {**policy, 'sources': [{'datasetId': self.entry['id'], 'file': filename,
                'sourceId': source['sourceId'], 'count': 1, 'sha256': hashlib.sha256(body).hexdigest()}]})
            save('dataset-audit.json', {'results': []})
            save('scene-exclusions.json', {**policy, 'reviews': []})
            for path in ('verified-scenes.json', 'scene-manifests.json', 'companion-media-routing.json.gz',
                         'photo-audit-decisions.json.gz', 'video-frame-routing.json.gz'):
                save(path, {**policy, 'scenes': []})
            save('gaussian-routing.json.gz', {**policy, **viewer, 'routes': []})
            save('photo-routing.json.gz', {**policy, **viewer, 'scenes': []})
            save('native-layouts.json.gz', {**policy, 'sources': [{**pinned, 'models': [self.model]}]})
            save('scene-photos.json.gz', photos)
            save('scene-contents.json.gz', {**policy, 'coverage': photos['coverage'], 'sources': [
                {**pinned, 'scenes': [{'kind': row[0], 'path': row[1], 'files': row[2], 'data': {}}]}]})
            build(root)
            output = root / 'public/hub/datasets/individual'
            self.assertEqual((output / 'manifests' / old_name).read_bytes(), old_bytes)
            card, = json.loads((output / 'packs/0.json').read_bytes())
            self.assertEqual(card[0], identity(source['sourceId'], row))
            proof = card[7]
            self.assertEqual(proof['photoAvailability'], 'sample_checked')
            self.assertEqual(proof['availableData']['images'], {'status': 'checked'})
            self.assertEqual(proof['photoAudit'], scene['audit'])
            self.assertNotIn('sceneValidation', proof)
            target, = parse_qs(urlsplit(proof['viewerUrl']).query)['url']
            new_name = target.rsplit('/', 1)[-1]
            new_bytes = (output / 'manifests' / new_name).read_bytes()
            self.assertEqual(target, LAUNCH_ASSETS + hashlib.sha256(new_bytes).hexdigest() + '.manifest.json')
            expected = {k: v for k, v in original.items() if k not in ('skipImages', 'images')}
            expected['imagesPath'] = hf_url(self.entry, source['revision'], 'capture/images_2') + '/'
            self.assertEqual(json.loads(new_bytes), expected)

    def test_downsample_needs_the_exact_photo_geometry_paths_and_complete_receipts(self):
        policy = self.downsample_policy()
        for field, value in [('sampleHeight', 542), ('sampleWidth', 980), ('sampleWidth', 978),
                             ('samplePixels', 'deferred'), ('sampleBrowserRead', False), ('sampleDimensionsMatch', True),
                             ('sampleCalibration', None), ('sampleRegisteredName', 'b.jpg'), ('samplePath', 'capture/images/a.jpg'),
                             ('sceneRoot', '../images_2'), ('sampleSha256', 'bad'), ('samplePrefixSha256', ''),
                             ('listingComplete', False), ('policy', 'native_scene'), ('status', 'path_policy_required'),
                             ('downsample.factor', 2.0), ('downsample.factor', 3), ('downsample.orientation', True),
                             ('downsample.orientation', 6), ('downsample.metadataPath', 'other/nb-info.json'),
                             ('downsample.metadataPath', 'capture/images_2/nb-info.json'), ('downsample.metadataSha256', None),
                             ('downsample.registeredNamesSha256', 'bad'), ('downsample.originalManifestSha256', ''),
                             ('nameCheck.matched', 34), ('nameCheck.missing', 1), ('nameCheck.ambiguous', 1)]:
            broken = copy.deepcopy(policy)
            audit = broken['sources'][0]['scenes'][0]['audit']
            parent, _, name = field.rpartition('.')
            (audit[parent] if parent else audit)[name] = value
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                photo_scene_reviews({'entries': [self.entry]}, broken)
        policy['sources'][0]['scenes'][0]['audit']['nameCheck'].update(scope='prefix', totalRegistered=35)
        with self.assertRaisesRegex(ValueError, 'complete, unambiguous'):
            photo_scene_reviews({'entries': [self.entry]}, policy)

    def test_downsample_must_match_the_original_skipped_model_and_cannot_replace_other_launches(self):
        photos = photo_scene_reviews({'entries': [self.entry]}, self.downsample_policy())
        key, review = next(iter(photos.items()))
        native = self.native()
        parents = {self.entry['sourceId']: self.entry}
        for changes in ({'cameras': 2}, {'images': 36}, {'revision': 'b' * 40},
                        {'files': {**self.files, 'images': 'capture/sparse/1/images.bin'}}, {'skipImages': None}):
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'skipped native launch'):
                native_photo_assets(parents, {key: {**native, **changes}}, photos, hf_url)
        _, launches = native_photo_assets(parents, {key: native}, photos, hf_url)
        row = ['cameras', self.model[0], self.files, None]
        proof, _ = native_evidence(self.entry, row, 'a' * 40, native, hf_url)
        for change in ({'level': 'scene_verified'}, {'viewerUrl': 'https://example.org/other'}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'another model'):
                apply_photo_evidence(self.entry, row, 'a' * 40, {**proof, **change}, review,
                                     downsampled_manifest=launches[key])
        review['audit']['downsample']['originalManifestSha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'skipped native launch'):
            native_photo_assets(parents, {key: native}, photos, hf_url)

    def model_review(self, public=False):
        path = 'capture/transforms.json'
        url = hf_url(self.entry, 'a' * 40, path)
        if public:
            self.entry.update(sourceId='public:example', provider='public', dataUrl='https://example.org/' + 'a' * 40 + '/transforms.json')
            url = self.entry['dataUrl']; path = url
        return {'sourceId': self.entry['sourceId'], 'revision': 'a' * 40, 'kind': 'scene' if public else 'camera-scene',
                'path': 'capture', 'files': {'metadata': path}, 'loadPath': path, 'loadUrl': url,
                'viewerUrl': 'https://colmapview.opsiclear.com/?url=' + quote(url, safe=''),
                'counts': {'cameras': 1, 'images': 35, 'points': 0}, 'photos': [], 'export': 'colmap_model',
                'checks': {key: 'passed' for key in MODEL_CHECKS}, 'checkedAt': '2026-10-19', 'viewerVersion': '0.17.7',
                'viewerCommit': 'b' * 40, 'exportSha256': 'c' * 64,
                'sourceFiles': [{'path': path, 'url': url, 'bytes': 100, 'sha256': 'd' * 64, 'browserRead': True}]}

    def verify(self, review):
        return verified_scene_reviews({'entries': [self.entry]}, {'schemaVersion': 1, 'scenes': [review]})

    def test_metadata_model_exports_do_not_claim_original_photos(self):
        review = self.model_review()
        review['files'] = {'metadata:capture/transforms.json': review['loadPath']}
        self.verify(review)
        row = ['camera-scene', review['path'], review['files'], None]
        proof, _ = qualified_evidence(self.entry, row, 'a' * 40, review, hf_url)
        self.assertTrue(can_open_scene(self.entry, row, proof))
        self.assertEqual(proof['photoAvailability'], 'not_checked')
        self.assertEqual(proof['sceneValidation']['export'], 'colmap_model')
        for field in MODEL_CHECKS:
            broken = copy.deepcopy(review); broken['checks'].pop(field)
            with self.subTest(field), self.assertRaises(ValueError):
                self.verify(broken)
        for mutate in (lambda row: row['sourceFiles'].clear(), lambda row: row['sourceFiles'][0].update(url='https://example.org/other'),
                       lambda row: row['sourceFiles'][0].update(bytes=True), lambda row: row.update(export='colmap_images')):
            broken = copy.deepcopy(review); mutate(broken)
            with self.assertRaises(ValueError):
                self.verify(broken)

    def test_public_metadata_requires_a_bound_snapshot_and_exact_launch(self):
        review = self.model_review(public=True)
        review['sourceSnapshotSha256'] = source_snapshot(review['sourceFiles'])
        self.verify(review)
        row = ['scene', review['path'], review['files'], None]
        proof, _ = qualified_evidence(self.entry, row, 'a' * 40, review, hf_url)
        self.assertTrue(can_open_scene(self.entry, row, proof))
        broken = copy.deepcopy(review); broken['sourceSnapshotSha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'snapshot'):
            self.verify(broken)
        broken = copy.deepcopy(review); broken['loadUrl'] = 'https://example.org/model.ply'
        with self.assertRaises(ValueError):
            qualified_evidence(self.entry, row, 'a' * 40, broken, hf_url)

    def test_public_native_manifest_requires_all_original_bytes_and_its_own_content_hash(self):
        review = self.model_review(public=True)
        review['files'] = {role: 'https://example.org/model/' + role + '.bin' for role in ('cameras', 'images', 'points3d')}
        manifest = {'version': 1, 'baseUrl': LAUNCH_ASSETS, 'files': {'cameras': review['files']['cameras'],
                    'images': review['files']['images'], 'points3D': review['files']['points3d']},
                    'imagesPath': 'https://example.org/photos/', 'splats': []}
        name, body = launch_manifest_asset(manifest)
        url = LAUNCH_ASSETS + name
        review['files']['manifest'] = url
        review.update(launchManifest=manifest, loadPath=url, loadUrl=url, viewerUrl='https://colmapview.opsiclear.com/?url=' + quote(url, safe=''),
                      sourceFiles=[{'path': path, 'url': path, 'bytes': 100, 'sha256': 'd' * 64, 'browserRead': True} for path in review['files'].values()])
        review['sourceFiles'][-1].update(bytes=len(body), sha256=hashlib.sha256(body).hexdigest())
        review['revision'] = review['sourceSnapshotSha256'] = source_snapshot(review['sourceFiles'])
        self.entry['facts'][0]['value'] = review['revision']; self.entry['dataUrl'] = url
        self.verify(review)
        for mutate in (lambda r: r['sourceFiles'].pop(0), lambda r: r['sourceFiles'][-1].update(bytes=1),
                       lambda r: r['launchManifest']['files'].update(cameras='https://example.org/other.bin'),
                       lambda r: r.update(revision='f' * 64)):
            broken = copy.deepcopy(review); mutate(broken)
            broken['sourceSnapshotSha256'] = source_snapshot(broken['sourceFiles'])
            with self.subTest(mutate=mutate), self.assertRaises(ValueError):
                self.verify(broken)

    def test_partial_frames_and_nonempty_model_exports_need_their_own_checks(self):
        review = self.model_review()
        review['frameCoverage'] = {'metadataFrames': 40, 'missingRgbFrames': 5, 'listingComplete': True, 'listingBrowserRead': True,
            'listingUrl': 'https://huggingface.co/api/datasets/owner/data/tree/' + 'a' * 40 + '/capture', 'listingSha256': 'f' * 64}
        self.verify(review)
        for field, value in [('missingRgbFrames', 6), ('listingComplete', False), ('listingBrowserRead', False),
                             ('listingUrl', 'https://huggingface.co/api/datasets/other/data/tree/' + 'a' * 40 + '/capture')]:
            broken = copy.deepcopy(review); broken['frameCoverage'][field] = value
            with self.subTest(field), self.assertRaises(ValueError):
                self.verify(broken)
        review['counts']['points'] = 4
        with self.assertRaisesRegex(ValueError, 'point value'):
            self.verify(review)
        review['checks']['pointValues'] = 'passed'
        with self.assertRaisesRegex(ValueError, 'Companion points'):
            self.verify(review)
        path = 'capture/points_gt.ply'
        review['files']['asset:' + path] = path
        review['companionPointCloud'] = path
        with self.assertRaisesRegex(ValueError, 'receipt'):
            self.verify(review)
        review['sourceFiles'].append({'path': path, 'url': hf_url(self.entry, 'a' * 40, path),
                                      'bytes': 100, 'sha256': 'e' * 64, 'browserRead': True})
        self.verify(review)
        for field, value in [('companionPointCloud', 'capture/mesh.obj'), ('counts', {**review['counts'], 'points': 0})]:
            broken = copy.deepcopy(review); broken[field] = value
            with self.subTest(field), self.assertRaisesRegex(ValueError, 'Companion points'):
                self.verify(broken)

    def test_discovery_records_all_supported_camera_filename_families(self):
        names = ['transforms.json', 'cameras.json', 'reconstruction.json', 'reconstruction_example.json',
                 'sfm_data.json', 'bundle.out', 'poses_bounds.npy', 'cameras_sphere.npz']
        rows = individual_records(['scene/' + name for name in names] + ['objects/file.ply'])
        self.assertEqual({row[1] for row in rows if row[0] == 'camera-metadata'}, {'scene/' + name for name in names})

    def test_unknown_inventory_and_positive_exact_samples_have_distinct_requirements(self):
        audit = {'status': 'not_checked', 'policy': 'photo_inventory_pending', 'listingComplete': False,
                 'checkedAt': '2026-10-19', 'summary': 'Image availability remains unknown.'}
        policy = {'schemaVersion': 1, 'coverage': 'all_published_scenes', 'sources': [{'sourceId': self.entry['sourceId'],
                  'revision': 'a' * 40, 'scenes': [{'kind': 'cameras', 'path': self.model[0], 'files': self.files, 'audit': audit}]}]}
        photo_scene_reviews({'entries': [self.entry]}, policy)
        audit.update(status='sample_checked', policy='exact_registered_sample', samplePath='capture/images/a.jpg',
                     sampleRegisteredName='a.jpg', samplePrefixSha256='c' * 64, sampleDimensionsMatch=True,
                     sampleBrowserRead=True, samplePixels='deferred')
        photo_scene_reviews({'entries': [self.entry]}, policy)
        audit['sampleDimensionsMatch'] = False
        with self.assertRaises(ValueError):
            photo_scene_reviews({'entries': [self.entry]}, policy)
        audit['status'] = 'path_policy_required'
        photo_scene_reviews({'entries': [self.entry]}, policy)
