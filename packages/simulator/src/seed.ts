import type { ShiftedClock } from './clock.js';
import type { SimEngine } from './engine.js';
import { fakeAddress, fakePerson, int, pick } from './fixtures.js';

const HOUR = 3600_000;

/**
 * Writes a fictitious history into the engine by moving a shifted clock from
 * `days` ago up to now and letting the lifecycle run. Webhooks produced on the
 * way stay in the outbox and are delivered once a receiver registers, so a
 * freshly started panel opens with data. Scenario chaos (lost and duplicated
 * webhooks) applies, which produces divergences to reconcile.
 */
export function seedDemo(engine: SimEngine, clock: ShiftedClock, days = 7): void {
  const rng = engine.rng;
  const start = -days * 24 * HOUR;
  for (let i = 0; i < 12; i++) {
    const p = fakePerson(rng);
    engine.state.users.set(p.euid, {
      ...p,
      dailyVolumeInCents: int(rng, 0, 300_000),
      maxDailyInCents: 500_000,
      isBlocked: i === 11,
    });
  }
  const users = [...engine.state.users.values()];
  const networks = [
    () => fakeAddress.liquid(rng),
    () => fakeAddress.liquidConfidential(rng),
    () => fakeAddress.liquid(rng),
    () => fakeAddress.arkade(rng),
    () => fakeAddress.spark(rng),
  ];

  const scenario = engine.scenario;
  let t = start;
  let n = 0;
  while (t < -10 * 60_000) {
    clock.shift = t;
    const roll = rng();
    if (roll < 0.55) {
      n++;
      const user = pick(rng, users);
      const d = engine.createDeposit({
        amountInCents: pick(rng, [1500, 2500, 5000, 9990, 15000, 25000, 49900, 120000]),
        depixAddress: pick(rng, networks)(),
        euid: user.euid,
        endUserTaxNumber: user.taxNumber,
        ...(n % 17 === 0 ? { delayDepixInHours: 2 } : {}),
      });
      d.next = undefined;
      const fate = rng();
      if (fate < 0.12) {
        // never paid: expires
      } else {
        clock.shift = t + int(rng, 1, 8) * 60_000;
        if (n % 23 === 0) engine.scenario = { ...scenario, depositFlow: 'under-bank-review' };
        else if (n % 29 === 0) engine.scenario = { ...scenario, depositFlow: 'unknown-status' };
        else if (n % 31 === 0) engine.scenario = { ...scenario, depositFlow: 'will-refund' };
        engine.payDeposit(
          d,
          n % 7 === 0 ? { customerMessage: `Pedido FICTÍCIO #${1000 + n}` } : {},
        );
        engine.scenario = scenario;
      }
    } else if (roll < 0.68) {
      const user = pick(rng, users);
      const w = engine.createWithdraw({
        pixKey: user.pixKey,
        payoutAmountInCents: pick(rng, [5000, 12000, 30000, 80000]),
        taxNumber: user.taxNumber,
        refundAddress: fakeAddress.liquid(rng),
        timeout: 3600,
      });
      w.next = undefined;
      clock.shift = t + int(rng, 2, 10) * 60_000;
      const f = rng();
      if (f < 0.1) {
        // never funded
      } else if (f < 0.16) {
        engine.fundWithdraw(w, Math.round(w.depositAmountInCents * 0.8)); // beyond 5%: ignored, refunded silently
      } else {
        const flow = f < 0.24 ? 'returned' : f < 0.3 ? 'error-then-sent' : 'normal';
        engine.scenario = { ...scenario, withdrawFlow: flow };
        engine.fundWithdraw(w, f < 0.4 ? w.depositAmountInCents + 300 : undefined);
        for (let k = 0; k < 8; k++) {
          clock.shift += engine.cfg.stepMs * 2;
          engine.advanceLifecycle();
        }
        engine.scenario = scenario;
      }
    }
    // let the lifecycle run for this step, without delivering webhooks yet
    for (let k = 0; k < 6; k++) {
      clock.shift += engine.cfg.stepMs;
      engine.advanceLifecycle();
    }
    t += int(rng, 20, 160) * 60_000;
  }
  // MEDs on a few paid deposits, one with a principal different from the deposit
  const paid = [...engine.state.deposits.values()].filter((d) => d.status === 'depix_sent');
  for (const [i, d] of paid.filter((_, i) => i % 11 === 3).entries()) {
    clock.shift = Math.min(-HOUR, d.createdAt - clock.now() + clock.shift + 6 * HOUR);
    engine.openMed(
      d,
      i === 0 ? Math.round((d.paidAmountInCents ?? d.amountInCents) * 0.6) : undefined,
    );
    clock.shift += engine.cfg.stepMs * 6;
    engine.advanceLifecycle();
  }
  // Open items in the last hour, so the panel shows live work.
  clock.shift = -50 * 60_000;
  const held = engine.createDeposit({
    amountInCents: 87000,
    depixAddress: fakeAddress.liquid(rng),
  });
  held.next = undefined;
  engine.scenario = { ...scenario, depositFlow: 'under-bank-review' };
  engine.payDeposit(held);
  engine.scenario = scenario;
  held.next = {
    at: clock.now() + 30 * 24 * HOUR,
    status: 'approved',
    note: 'bank released the funds',
  };
  const delayed = engine.createDeposit({
    amountInCents: 42000,
    depixAddress: fakeAddress.spark(rng),
    delayDepixInHours: 24,
  });
  delayed.next = undefined;
  engine.payDeposit(delayed);
  clock.shift = -30 * 60_000;
  const unknown = engine.createDeposit({
    amountInCents: 3300,
    depixAddress: fakeAddress.arkade(rng),
  });
  unknown.next = undefined;
  engine.scenario = { ...scenario, depositFlow: 'unknown-status' };
  engine.payDeposit(unknown);
  engine.scenario = scenario;
  unknown.next = { at: clock.now() + 3 * HOUR, status: 'approved' };
  const wd = engine.createWithdraw({
    pixKey: pick(rng, users).pixKey,
    payoutAmountInCents: 25000,
    taxNumber: pick(rng, users).taxNumber,
    timeout: 86_400,
  });
  wd.next = undefined;
  for (let k = 0; k < 10; k++) {
    clock.shift += engine.cfg.stepMs;
    engine.advanceLifecycle();
  }
  clock.shift = -3 * 60_000;
  const fresh = engine.createDeposit({ amountInCents: 9900, timeout: 3600 });
  fresh.next = {
    at: clock.now() + 2 * 60_000 + engine.cfg.stepMs,
    status: '__pay__',
    note: 'auto-paid by scenario',
  };
  clock.shift = 0;
  engine.advanceLifecycle();
}

/** Many deposits in the last hour, to exceed the 200-row cap of GET /deposits. */
export function seedOverflow(engine: SimEngine, clock: ShiftedClock, count = 260): void {
  for (let i = 0; i < count; i++) {
    clock.shift = -HOUR + Math.floor((i * HOUR) / count);
    const d = engine.createDeposit({ amountInCents: 1000 + i });
    d.next = undefined;
  }
  clock.shift = 0;
}
