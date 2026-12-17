import { describe, expect, it } from 'vitest'
import { parseJavaFile } from './java-declaration-parser'

const SOURCE = `package a.b;
import java.util.*;
import static x.Y.z;
@SuppressWarnings({"a", "b"}) public sealed abstract class Foo<T extends Comparable<T>> extends Bar<T> implements Baz, Qux permits A {
  int a, b = 2;
  Map<String, Integer> m = new HashMap<String, Integer>(), n;
  Runnable r = () -> { int hidden = 1; };
  Object o = new Object() { void anon() {} };
  static { String s = "}"; }
  String tb = """
     { } "
     """;
  public Foo(int a, String... rest) {}
  public <U> List<U> gen(Map<K, V> x, int[] y) throws IOException { return null; }
  abstract void ab();
  record P(int x, String y) { P { } }
  enum Color { RED(1), GREEN { void f() {} }, BLUE; int v; }
}
`

describe('parseJavaFile', () => {
  const file = parseJavaFile(SOURCE)
  const foo = file.types[0]

  it('reads package, imports and the type header', () => {
    expect(file.packageName).toBe('a.b')
    expect(file.imports).toEqual([
      { name: 'java.util', isStatic: false, isWildcard: true },
      { name: 'x.Y.z', isStatic: true, isWildcard: false }
    ])
    expect(foo.qualifiedName).toBe('a.b.Foo')
    expect(foo.superTypes).toEqual(['Bar', 'Baz', 'Qux'])
    expect(foo).toMatchObject({ line: 4, column: 60, endLine: 18 })
  })

  it('ignores braces in strings, text blocks, lambdas and anonymous classes', () => {
    expect(foo.members.map((m) => `${m.kind}:${m.name}:${m.line}`)).toEqual([
      'field:a:5',
      'field:b:5',
      'field:m:6',
      'field:n:6',
      'field:r:7',
      'field:o:8',
      'field:tb:10',
      'constructor:Foo:13',
      'method:gen:14',
      'method:ab:15'
    ])
    expect(foo.members.find((m) => m.name === 'tb')?.endLine).toBe(12)
  })

  it('records arity, varargs and return types', () => {
    const ctor = foo.members.find((m) => m.kind === 'constructor')
    const gen = foo.members.find((m) => m.name === 'gen')
    expect(ctor).toMatchObject({ paramCount: 2, isVarArgs: true })
    expect(gen).toMatchObject({ paramCount: 2, typeName: 'List' })
  })

  it('parses records and enums nested in the type', () => {
    const [record, color] = foo.nestedTypes
    expect(record.members.map((m) => `${m.kind}:${m.name}`)).toEqual([
      'field:x',
      'field:y',
      'constructor:P'
    ])
    expect(color.members.map((m) => `${m.kind}:${m.name}`)).toEqual([
      'enum-constant:RED',
      'enum-constant:GREEN',
      'enum-constant:BLUE',
      'field:v'
    ])
  })

  it('returns what it recognised for truncated input instead of throwing', () => {
    const partial = parseJavaFile('package p;\npublic class A {\n  void f(int a) {\n    if (x) {\n')
    expect(partial.types[0].members.map((m) => m.name)).toEqual(['f'])
  })
})

describe('parseJavaFile generic default methods', () => {
  it('does not invent fields for `default <T>` interface methods', () => {
    const src =
      'interface X { default <T> T get(Class<T> c) { return null; } default <T extends Foo> void h(); }'
    expect(parseJavaFile(src).types[0].members.map((m) => `${m.kind}:${m.name}`)).toEqual([
      'method:get',
      'method:h'
    ])
  })
})
