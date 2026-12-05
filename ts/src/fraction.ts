/** Exact rationals, matching Python's `fractions.Fraction` where OV uses it. Trusted. */

function gcd(a: bigint, b: bigint): bigint {
  if (a < 0n) a = -a;
  if (b < 0n) b = -b;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

const CANONICAL = /^-?(0|[1-9][0-9]*)(\/[1-9][0-9]*)?$/;

export class Frac {
  /** Always reduced, with a positive denominator. */
  private constructor(readonly n: bigint, readonly d: bigint) {}

  static readonly ZERO = new Frac(0n, 1n);
  static readonly ONE = new Frac(1n, 1n);

  static of(n: bigint, d: bigint = 1n): Frac {
    if (d === 0n) throw new RangeError("Fraction(" + n + ", 0)");
    if (d < 0n) {
      n = -n;
      d = -d;
    }
    const g = gcd(n, d);
    return g === 1n ? new Frac(n, d) : new Frac(n / g, d / g);
  }

  static int(n: number | bigint): Frac {
    return new Frac(BigInt(n), 1n);
  }

  /** Read a rational written exactly as `str(Fraction)` writes it; anything else throws. */
  static parse(s: unknown): Frac {
    if (typeof s !== "string" || !CANONICAL.test(s)) {
      throw new Error(`not a canonical rational: ${JSON.stringify(s)}`);
    }
    const slash = s.indexOf("/");
    const f = slash < 0 ? Frac.of(BigInt(s)) : Frac.of(BigInt(s.slice(0, slash)), BigInt(s.slice(slash + 1)));
    if (f.toString() !== s) throw new Error(`not a canonical rational: ${JSON.stringify(s)}`);
    return f;
  }

  toString(): string {
    return this.d === 1n ? this.n.toString() : `${this.n}/${this.d}`;
  }

  isZero(): boolean {
    return this.n === 0n;
  }

  isInt(): boolean {
    return this.d === 1n;
  }

  eq(o: Frac): boolean {
    return this.n === o.n && this.d === o.d;
  }

  cmp(o: Frac): number {
    const l = this.n * o.d;
    const r = o.n * this.d;
    return l < r ? -1 : l > r ? 1 : 0;
  }

  neg(): Frac {
    return new Frac(-this.n, this.d);
  }

  abs(): Frac {
    return this.n < 0n ? this.neg() : this;
  }

  add(o: Frac): Frac {
    return this.d === o.d ? Frac.of(this.n + o.n, this.d) : Frac.of(this.n * o.d + o.n * this.d, this.d * o.d);
  }

  sub(o: Frac): Frac {
    return this.add(o.neg());
  }

  mul(o: Frac): Frac {
    return Frac.of(this.n * o.n, this.d * o.d);
  }

  /** Throws on division by zero; callers check first. */
  div(o: Frac): Frac {
    return Frac.of(this.n * o.d, this.d * o.n);
  }

  /** Integer power; a negative exponent of zero throws. */
  pow(k: bigint): Frac {
    if (k >= 0n) return new Frac(this.n ** k, this.d ** k);
    return Frac.of(this.d ** -k, this.n ** -k);
  }
}
