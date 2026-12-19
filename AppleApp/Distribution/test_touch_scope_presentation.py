import pathlib, re, subprocess, sys, tempfile
source = pathlib.Path(sys.argv[1]).read_text()
compiler = sys.argv[2]
match = re.search(r'(?ms)^private struct NativeTouchScopePresentation: Equatable \{.*?^\}', source)
assert match, 'Apple UI has no shared state for independent expiry'
surface = source.split('private struct NativeTouchSurface: View', 1)[1]
assert 'while !Task.isCancelled && refreshScopes()' in surface
assert 'if scopes.copy && gate.permits(.copy)' in surface
assert 'if scopes.paste && gate.permits(.paste)' in surface
assert 'if scopes.key && gate.permits(.key)' in surface
assert 'keyboard = false' in surface and 'text = ""' in surface
assert '.frame(minWidth:44,minHeight:44,alignment:.leading)' in surface, 'touch label frame undersized'
assert '.contentShape(Rectangle())' in surface
assert surface.count('actionLabel(') == 4
assert '.id(ObjectIdentifier(gate))' in source
tests = """
func scenario(_ initial: (Bool,Bool,Bool), _ later: (Bool,Bool,Bool), _ expected: (Bool,Bool,Bool)) {
    var state = NativeTouchScopePresentation()
    state.narrow(key:initial.0, copy:initial.1, paste:initial.2)
    state.narrow(key:later.0, copy:later.1, paste:later.2)
    precondition(state.key == expected.0 && state.copy == expected.1 && state.paste == expected.2)
    precondition(state.hasVisibleScope == (expected.0 || expected.1 || expected.2))
}
func checkScopes() {
    scenario((false,true,true),(false,false,true),(false,false,true))
    scenario((false,true,true),(false,true,false),(false,true,false))
    scenario((true,true,true),(false,true,true),(false,true,true))
    scenario((true,true,true),(true,false,false),(true,false,false))
    scenario((true,true,true),(false,false,false),(false,false,false))
    scenario((true,false,true),(true,true,true),(true,false,true))
    scenario((false,false,false),(true,true,true),(false,false,false))
    scenario((true,true,true),(true,true,true),(true,true,true))
    print("8/8 native Swift scope scenarios")
}
checkScopes()
"""
with tempfile.TemporaryDirectory() as t:
    path = pathlib.Path(t) / 'main.swift'
    path.write_text(match.group().replace('private struct', 'struct',1) + tests)
    exe = str(path.with_suffix(''))
    subprocess.run([compiler, '-module-cache-path', t, str(path), '-o', exe], check=True)
    subprocess.run([exe], check=True)
subprocess.run([compiler, '-frontend', '-parse', sys.argv[1]], check=True)
print('RemotePanel.swift syntax passed; SwiftUI linkage/UI not run')
