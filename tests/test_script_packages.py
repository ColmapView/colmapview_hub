import ast
import json
from pathlib import Path
import shlex
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / 'scripts'


def package_errors(tree, local_names):
    sys_names = set()
    path_names = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name == 'sys':
                    sys_names.add(alias.asname or 'sys')
                if alias.name.split('.')[0] in local_names:
                    yield f'{node.lineno}: use a package-relative import for {alias.name}'
        elif isinstance(node, ast.ImportFrom) and not node.level:
            if node.module == 'sys':
                path_names.update(alias.asname or 'path' for alias in node.names if alias.name == 'path')
            if node.module.split('.')[0] in local_names:
                yield f'{node.lineno}: use a package-relative import for {node.module}'

    if not sys_names and not path_names:
        return

    def is_path(node):
        return (isinstance(node, ast.Name) and node.id in path_names or
                isinstance(node, ast.Attribute) and node.attr == 'path' and
                isinstance(node.value, ast.Name) and node.value.id in sys_names)

    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if node.func.attr in {'append', 'clear', 'extend', 'insert', 'pop', 'remove', 'reverse', 'sort'} and is_path(node.func.value):
                yield f'{node.lineno}: do not mutate sys.path'
        elif isinstance(node, (ast.Attribute, ast.Subscript)) and isinstance(node.ctx, (ast.Store, ast.Del)):
            if is_path(node.value if isinstance(node, ast.Subscript) else node):
                yield f'{node.lineno}: do not modify sys.path'
        elif isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name) and is_path(node.target):
            yield f'{node.lineno}: do not modify sys.path'


class ScriptPackageTests(unittest.TestCase):
    def test_npm_python_commands_target_existing_modules_from_the_hub_root(self):
        commands = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['scripts']
        for name, command in commands.items():
            words = shlex.split(command)
            for i, word in enumerate(words):
                if Path(word).name not in {'python', 'python3', 'run-python.mjs'}:
                    continue
                with self.subTest(script=name):
                    self.assertEqual(words[i + 1], '-m')
                    module = words[i + 2]
                    if module != 'unittest':
                        parts = module.split('.')
                        self.assertEqual(parts[0], 'scripts')
                        self.assertGreaterEqual(len(parts), 3)
                        self.assertTrue(all(part.isidentifier() for part in parts), module)
                        self.assertTrue(ROOT.joinpath(*parts).with_suffix('.py').is_file(), module)

    def test_scripts_import_each_other_as_package_modules(self):
        modules = list(SCRIPTS.rglob('*.py'))
        local_names = {path.stem for path in modules} | {path.parent.name for path in modules}
        for path in modules:
            with self.subTest(module=path.relative_to(ROOT)):
                tree = ast.parse(path.read_bytes(), filename=str(path))
                self.assertEqual(list(package_errors(tree, local_names)), [])

    def test_package_policy_distinguishes_local_imports_and_path_mutation_from_normal_imports(self):
        names = {'scripts', 'catalog', 'scene_contents'}
        valid = 'import sys\nfrom . import scene_contents\nfrom ..catalog import scene_contents\nprint(sys.path[0])'
        self.assertEqual(list(package_errors(ast.parse(valid), names)), [])
        for code in ('import scripts.catalog.scene_contents', 'from catalog import scene_contents',
                     'from scene_contents import source_path', 'import sys as s; s.path.insert(0, "scripts")',
                     'from sys import path as p; p.append("scripts")', 'import sys; sys.path[:] = []',
                     'import sys; sys.path += ["scripts"]'):
            with self.subTest(code=code):
                self.assertTrue(list(package_errors(ast.parse(code), names)))
