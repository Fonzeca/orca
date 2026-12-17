import { describe, expect, it } from 'vitest'
import { resolveJavaDefinition } from './java-definition-resolver'
import { JavaWorkspaceIndex } from './java-workspace-index'

// `|` marks the cursor in `current`; other files are indexed as-is.
function resolveAt(
  files: Record<string, string>,
  current: string,
  filePath = '/w/Main.java',
  tail = 1
): string[] {
  const index = new JavaWorkspaceIndex()
  for (const [path, text] of Object.entries(files)) {
    index.setFile(`/w/${path}`, text)
  }
  const mark = current.indexOf('|')
  const before = current.slice(0, mark)
  const result = resolveJavaDefinition(index, {
    filePath,
    text: before + current.slice(mark + 1),
    line: before.split('\n').length,
    column: before.length - before.lastIndexOf('\n')
  })
  return result.map(
    (l) => `${l.filePath.split('/').slice(-tail).join('/')}:${l.line}:${l.column}:${l.kind}`
  )
}

const resolveWithDirs = (files: Record<string, string>, current: string): string[] =>
  resolveAt(files, current, '/w/c/Main.java', 2)

describe('receiver resolved to a project type never falls back to unrelated members', () => {
  const other = { 'Other.java': 'package p;\nclass Other { void save(Object o) {} }' }

  it('returns nothing for a member missing from a repository interface with external supertypes', () => {
    const files = {
      ...other,
      'UserRepository.java':
        'package p;\ninterface UserRepository extends JpaRepository<User, Long> {}',
      'User.java': 'package p;\nclass User {}'
    }
    const main =
      'package p;\nclass Main {\n  UserRepository userRepository;\n  void f(User u) { userRepository.sa|ve(u); }\n}'
    expect(resolveAt(files, main)).toEqual([])
  })

  it('points Lombok accessors at the backing field', () => {
    const files = {
      'Foo.java': 'package p;\n@Data class Foo { private String name; }',
      'Z.java': 'package p;\nclass Z { String getName() { return ""; } }'
    }
    const main = 'package p;\nclass Main { void f(Foo foo) { foo.getNa|me(); } }'
    expect(resolveAt(files, main)).toEqual(['Foo.java:2:34:field'])
  })

  it('returns nothing for members of string literals and primitives', () => {
    const files = { 'Z.java': 'package p;\nclass Z { int length() { return 0; } }' }
    expect(resolveAt(files, 'package p;\nclass Main { void f() { "x".le|ngth(); } }')).toEqual([])
    expect(resolveAt(files, 'package p;\nclass Main { void f(int[] a) { a.le|ngth; } }')).toEqual(
      []
    )
  })
})

describe('override collapsing only applies between related types', () => {
  it('keeps same-named methods of unrelated types behind an external import', () => {
    const files = {
      'a/Result.java': 'package a;\npublic class Result { Object get() { return null; } }',
      'b/Result.java': 'package b;\npublic class Result { Object get() { return null; } }'
    }
    const main = 'package c;\nimport org.ext.Result;\nclass M { void f(Result r) { r.ge|t(); } }'
    expect(resolveWithDirs(files, main)).toEqual([
      'a/Result.java:2:30:method',
      'b/Result.java:2:30:method'
    ])
  })

  it('keeps both candidates for wildcard-imported classes with the same name', () => {
    const files = {
      'a/Util.java': 'package a;\npublic class Util { public static void go() {} }',
      'b/Util.java': 'package b;\npublic class Util { public static void go() {} }'
    }
    const main = 'package c;\nimport a.*;\nimport b.*;\nclass M { void f() { Util.g|o(); } }'
    expect(resolveWithDirs(files, main)).toEqual([
      'a/Util.java:2:40:method',
      'b/Util.java:2:40:method'
    ])
  })
})

describe('local scopes', () => {
  it('declares a parenthesis-less lambda parameter even as a call argument', () => {
    const noise = { 'B.java': 'package p;\nclass B { int x; }' }
    const main =
      'package p;\nclass A {\n  void f(java.util.List<String> l) {\n    l.forEach(x -> g(x|));\n  }\n  void g(Object o) {}\n}'
    expect(resolveAt(noise, main)).toEqual(['Main.java:4:15:field'])
  })

  it('binds pattern variables in conditions, ternaries and switch cases', () => {
    const files = {
      'R.java': 'package p;\nclass R { void close() {} }',
      'S.java': 'package p;\nclass S { void close() {} }'
    }
    const bodies = [
      'if (o instanceof R r && r.cl|ose()) {}',
      'int v = o instanceof R r ? r.cl|ose() : 0;',
      'switch (o) { case R r -> r.cl|ose(); default -> {} }',
      'switch (o) { case R r when r.cl|ose() == null -> {} default -> {} }'
    ]
    for (const body of bodies) {
      const main = `package p;\nclass Main { void f(Object o) { ${body} } }`
      expect(resolveAt(files, main)).toEqual(['R.java:2:16:method'])
    }
  })

  it('ends loop and resource variables with their statement', () => {
    const forLoop =
      'package p;\nclass Main { int i; void f() { for (int i = 0; i < 3; i++) {} i|++; } }'
    expect(resolveAt({}, forLoop)).toEqual(['Main.java:2:18:field'])
    const forEach =
      'package p;\nclass Main { String r; void f(java.util.List<String> xs) { for (String r : xs) {} r|.trim(); } }'
    expect(resolveAt({}, forEach)).toEqual(['Main.java:2:21:field'])
    const resource =
      'package p;\nclass Main { Bar r; void f() throws Exception { try (Bar r = null) {} r|.go(); } }'
    expect(resolveAt({ 'Bar.java': 'package p;\nclass Bar {}' }, resource)).toEqual([
      'Main.java:2:18:field'
    ])
  })

  it('tells apart two methods on the same line', () => {
    const main =
      'package p;\nclass Main { int x; int get(int x) { return x; } void set(int y) { x| = y; } }'
    expect(resolveAt({}, main)).toEqual(['Main.java:2:18:field'])
  })

  it('resolves declarations qualified with a package to that exact type', () => {
    const files = {
      'a/Foo.java': 'package a;\nclass Foo { void bar() {} }',
      'b/Foo.java': 'package b;\nclass Foo { void bar() {} }'
    }
    const main = 'package c;\nclass M { private b.Foo foo; void f() { foo.ba|r(); } }'
    expect(resolveWithDirs(files, main)).toEqual(['b/Foo.java:2:18:method'])
  })
})

describe('other lookups', () => {
  it('resolves annotation elements to the annotation type or nothing', () => {
    const files = { 'Foo.java': 'package p;\n@interface Foo { String bar(); }' }
    expect(resolveAt(files, 'package p;\n@Foo(ba|r = "1") class C { String bar; }')).toEqual([
      'Foo.java:2:25:method'
    ])
    expect(resolveAt(files, 'package p;\n@Column(na|me = "x") class C { String name; }')).toEqual(
      []
    )
  })

  it('resolves constructors of qualified nested types', () => {
    const files = { 'B.java': 'package p;\nclass B { static class Inner { Inner(int a) {} } }' }
    expect(resolveAt(files, 'package p;\nclass M { void f() { new B.Inn|er(1); } }')).toEqual([
      'B.java:2:32:constructor'
    ])
  })

  it('does not resolve bare words in strings to fields or methods', () => {
    const main = 'package p;\nclass Main { String name; void f() { log("na|me"); } }'
    expect(resolveAt({}, main)).toEqual([])
  })

  it('finds the subtype of a type among many same-named types in other packages', () => {
    const files: Record<string, string> = {}
    for (let n = 0; n < 40; n++) {
      files[`p${n}/I.java`] = `package p${n};\ninterface I {}`
      files[`p${n}/Impl.java`] = `package p${n};\nclass Impl implements I {}`
    }
    const main = 'package p7;\ninterface I| {}'
    expect(resolveAt(files, main, '/w/p7/I.java', 2)).toEqual(['p7/Impl.java:2:7:class'])
  })
})
