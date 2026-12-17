import { describe, expect, it } from 'vitest'
import { JavaWorkspaceIndex } from './java-workspace-index'
import { listJavaDocumentSymbols, resolveJavaDefinition } from './java-definition-resolver'
import { javaIdentifierAt } from './java-cursor-context'

const SHAPE = '/w/com/acme/shape/Shape.java'
const CIRCLE = '/w/com/acme/shape/Circle.java'
const SQUARE = '/w/com/acme/shape/Square.java'
const BASE = '/w/com/acme/shape/BaseShape.java'
const STRINGS = '/w/com/acme/util/Strings.java'
const COLOR = '/w/com/acme/app/Color.java'
const MAIN = '/w/com/acme/app/Main.java'

const SOURCES: Record<string, string> = {
  [SHAPE]: `package com.acme.shape;

public interface Shape {
    double area();
    String name(int verbose);
}
`,
  [CIRCLE]: `package com.acme.shape;

public class Circle extends BaseShape implements Shape {
    private final double radius;
    public Circle(double radius) { this.radius = radius; }
    public Circle() { this(1.0); }
    @Override public double area() { return Math.PI * radius * radius; }
    public String name(int verbose) { return "circle"; }
}
`,
  [SQUARE]: `package com.acme.shape;

public class Square extends BaseShape implements Shape {
    public Square(int side) {}
    public double area() { return 0; }
    public String name(int verbose) { return "square"; }
}
`,
  [BASE]: `package com.acme.shape;

public abstract class BaseShape {
    protected int id;
    public String describe() { return "shape"; }
    public static class Meta {}
}
`,
  [STRINGS]: `package com.acme.util;

public final class Strings {
    public static String pad(String s) { return s; }
    public static String pad(String s, int n) { return s; }
    public static String join(String... parts) { return ""; }
}
`,
  [COLOR]: `package com.acme.app;

public enum Color {
    RED(1), GREEN(2) { String hex() { return "g"; } };
    private final int code;
    Color(int code) { this.code = code; }
    String hex() { return "x"; }
}
record Point(int x, int y) {}
`,
  [MAIN]: `package com.acme.app;

import com.acme.shape.*;
import com.acme.util.Strings;
import static com.acme.util.Strings.pad;
import java.util.List;

public class Main {
    private final List<Shape> shapes = new java.util.ArrayList<>();
    private Circle favorite;

    public static void main(String[] args) {
        Shape s = new Circle(2.0);
        double a = s.area();
        String label = pad("x") + pad("y", 4) + Strings.join("a", "b", "c");
        var sq = new Square(3);
        sq.describe();
        for (Shape each : shapes) {
            each.name(1);
        }
        shapes.forEach(x -> x.area());
        Runnable r = new Runnable() { public void run() { helper(); } };
        String tb = """
            { not code } Square
            """;
        favorite.area();
        BaseShape.Meta meta = null;
        Color c = Color.RED;
        c.hex();
        Point p = new Point(1, 2);
        p.x();
    }

    static void helper() {}
    static void helper(int n) {}
}
`
}

function buildIndex(): JavaWorkspaceIndex {
  const index = new JavaWorkspaceIndex()
  for (const [path, text] of Object.entries(SOURCES)) {
    index.setFile(path, text)
  }
  return index
}

// Cursor lands `offset` chars into the nth occurrence of `needle` so the test names the identifier, not coordinates.
function at(path: string, needle: string, nth = 1, offset = 0, text = SOURCES[path]) {
  let from = -1
  for (let i = 0; i < nth; i++) {
    from = text.indexOf(needle, from + 1)
  }
  const before = text.slice(0, from + offset)
  return {
    filePath: path,
    text,
    line: before.split('\n').length,
    column: before.length - before.lastIndexOf('\n')
  }
}

function where(index: JavaWorkspaceIndex, request: ReturnType<typeof at>) {
  return resolveJavaDefinition(index, request).map(
    (l) => `${l.filePath.split('/').pop()}:${l.line}:${l.column}:${l.kind}`
  )
}

describe('resolveJavaDefinition', () => {
  const index = buildIndex()

  it('resolves wildcard-imported types and explicit imports to the exact declaration', () => {
    expect(where(index, at(MAIN, 'Shape s', 1))).toEqual(['Shape.java:3:18:interface'])
    expect(where(index, at(MAIN, 'Strings;', 1))).toEqual(['Strings.java:3:20:class'])
    expect(where(index, at(MAIN, 'pad;', 1))).toEqual([
      'Strings.java:4:26:method',
      'Strings.java:5:26:method'
    ])
  })

  it('ranks constructors by argument count and falls back to every constructor', () => {
    expect(where(index, at(MAIN, 'Circle(2.0)', 1))).toEqual([
      'Circle.java:5:12:constructor',
      'Circle.java:6:12:constructor'
    ])
    expect(where(index, at(CIRCLE, 'this(1.0)', 1))).toEqual([
      'Circle.java:5:12:constructor',
      'Circle.java:6:12:constructor'
    ])
  })

  it('infers receiver types from declared, var, for-each and field types', () => {
    expect(where(index, at(MAIN, 'area();', 1))).toEqual(['Shape.java:4:12:method'])
    expect(where(index, at(MAIN, 'describe', 1))).toEqual(['BaseShape.java:5:19:method'])
    expect(where(index, at(MAIN, 'name(1)', 1))).toEqual(['Shape.java:5:12:method'])
    expect(where(index, at(MAIN, 'favorite.area', 1, 9))).toEqual(['Circle.java:7:29:method'])
  })

  it('goes to the local variable declaration for a local receiver', () => {
    expect(where(index, at(MAIN, 's.area', 1))).toEqual(['Main.java:13:15:field'])
  })

  it('uses static imports and varargs, ranking by arity', () => {
    expect(where(index, at(MAIN, 'pad("y"', 1))).toEqual([
      'Strings.java:5:26:method',
      'Strings.java:4:26:method'
    ])
    expect(where(index, at(MAIN, 'pad("y", 4)', 1))[0]).toBe('Strings.java:5:26:method')
    expect(where(index, at(MAIN, 'join(', 1))).toEqual(['Strings.java:6:26:method'])
  })

  it('falls back to every member with that name when the receiver type is unknown (lambda parameter)', () => {
    expect(where(index, at(MAIN, 'x.area', 1, 2)).sort()).toEqual([
      'Circle.java:7:29:method',
      'Shape.java:4:12:method',
      'Square.java:5:19:method'
    ])
  })

  it('resolves unqualified calls inside anonymous classes by arity and is not fooled by text blocks', () => {
    expect(where(index, at(MAIN, 'helper();', 1))).toEqual([
      'Main.java:34:17:method',
      'Main.java:35:17:method'
    ])
    expect(where(index, at(MAIN, 'Square\n', 1))).toEqual(['Square.java:3:14:class'])
  })

  it('resolves nested types, enum constants, enum methods and record accessors', () => {
    expect(where(index, at(MAIN, 'Meta meta', 1))).toEqual(['BaseShape.java:6:25:class'])
    expect(where(index, at(MAIN, 'RED;', 1))).toEqual(['Color.java:4:5:enum-constant'])
    expect(where(index, at(MAIN, 'hex()', 1))).toEqual(['Color.java:7:12:method'])
    expect(where(index, at(MAIN, 'p.x()', 1, 2))).toEqual(['Color.java:9:18:field'])
  })

  it('returns implementations for interface methods and subtypes for types, itself otherwise', () => {
    expect(where(index, at(SHAPE, 'area', 1)).sort()).toEqual([
      'Circle.java:7:29:method',
      'Square.java:5:19:method'
    ])
    expect(where(index, at(SHAPE, 'Shape', 1)).sort()).toEqual([
      'Circle.java:3:14:class',
      'Square.java:3:14:class'
    ])
    expect(where(index, at(STRINGS, 'join', 1))).toEqual(['Strings.java:6:26:method'])
  })

  it('computes same-file results from request.text without mutating the index', () => {
    const shifted = `\n\n\n${SOURCES[MAIN]}`
    expect(where(index, at(MAIN, 'helper();', 1, 0, shifted))).toEqual([
      'Main.java:37:17:method',
      'Main.java:38:17:method'
    ])
    expect(where(index, at(MAIN, 'helper();', 1))).toEqual([
      'Main.java:34:17:method',
      'Main.java:35:17:method'
    ])
  })

  it('resolves Javadoc references inside comments', () => {
    const text = `package com.acme.app;\nimport com.acme.shape.*;\n/** See {@link Circle#area} */\nclass Doc {}\n`
    const idx = buildIndex()
    expect(where(idx, at('/w/Doc.java', 'area', 1, 0, text))).toEqual(['Circle.java:7:29:method'])
  })

  it('never throws on garbage input', () => {
    expect(
      resolveJavaDefinition(index, { filePath: MAIN, text: 'class { ((( "', line: 1, column: 3 })
    ).toEqual([])
  })
})

describe('listJavaDocumentSymbols and javaIdentifierAt', () => {
  it('lists nested types with member kinds', () => {
    const [color] = listJavaDocumentSymbols(SOURCES[COLOR])
    expect(color.members.map((m) => `${m.kind}:${m.name}`)).toEqual([
      'enum-constant:RED',
      'enum-constant:GREEN',
      'field:code',
      'constructor:Color',
      'method:hex'
    ])
  })

  it('finds the identifier around the cursor', () => {
    expect(javaIdentifierAt('int fooBar = 1;', 1, 7)).toEqual({
      name: 'fooBar',
      startColumn: 5,
      endColumn: 11
    })
    expect(javaIdentifierAt('int fooBar = 1;', 1, 12)).toBeNull()
  })
})
