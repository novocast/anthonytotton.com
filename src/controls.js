import * as THREE from 'three';

/**
 * Driving controls: real force-based engine/gearbox + 2D velocity physics.
 *
 * Interface contract (see documentation/plans — car physics rewrite):
 *  - This module owns and writes `car.userData.transmission` ({mode, gear,
 *    lastShiftAt}) and `car.userData.driverIntent` ({throttle, brake}) — pure
 *    input → intent, no force math.
 *  - This module also owns the physics step itself: `car.userData.vehicle`
 *    (mass/gearing/drag spec + the real vx/vz velocity state) and
 *    `car.userData.rpm`, computed from a torque-curve × gear-ratio force
 *    model rather than being derived from speed for display.
 *  - Compat fields other systems already read — `car.userData.speed`,
 *    `.heading`, `.velHeading`, `.skidding`, `.lean`, `.pitch`, `.steer` —
 *    keep the same names/semantics, now DERIVED from vx/vz each frame, so
 *    effects.js/hud.js/cluster.js/main.js's suspension code need no changes.
 *
 * Controls: W/Up = throttle. Space = brake (always decelerates). S/Down =
 * reverse (engages reverse gear once nearly stopped, then acts as the
 * reverse accelerator). Shift/Ctrl = up/downshift in manual mode. T toggles
 * Auto ⇄ Manual (auto is default).
 */

// ── Vehicle spec (tunable — placeholder numbers, verify by feel/screenshot,
// see documentation/plans and [[task-specs-carry-untuned-constants]]) ───────
const MASS = 1550;              // kg, curb weight incl. driver
const WHEEL_RADIUS = 0.32;      // m
const WHEELBASE = 2.6;          // m — not yet used by the force model itself;
                                 // reserved for a future weight-transfer pass
const DRAG_COEFF = 1.6;         // N per (m/s)^2, lumped Cd*A*airDensity/2 —
                                 // tuned so 6th gear's redline-torque/drag
                                 // balance lands near TOP_SPEED_MPS (verified
                                 // in-browser; see documentation/plans)
const ROLLING_RESISTANCE = 240; // N, flat rolling drag
const TIRE_GRIP = 9.5;          // m/s^2 max lateral (de)accel before slip, ~0.97g
const MAX_BRAKE_FORCE = 9000;   // N at full brake pedal

const GEAR_RATIOS = [3.545, 2.111, 1.397, 1.032, 0.815, 0.667]; // 1st..6th
const REVERSE_RATIO = -3.153;
const FINAL_DRIVE = 4.10;

// RPM is stored in x1000/min, matching cluster.js's tachometer scale.
const IDLE_RPM = 0.9;
const REDLINE_RPM = 7.2;
const ENGINE_BRAKE_COEFF = 0.09;    // engine-braking torque per x1000 rpm
const NEUTRAL_REV_RANGE = 5.5;      // free-rev spread above idle in neutral
const STANDSTILL_BLIP_RANGE = 1.5;  // rev-blip spread above idle at a dead stop, in gear

// Simple piecewise-linear torque curve (Nm at the crank), rpm in x1000/min.
const TORQUE_CURVE = [
  { rpm: 0.9, nm: 220 },
  { rpm: 2.0, nm: 320 },
  { rpm: 3.5, nm: 400 }, // peak torque
  { rpm: 5.0, nm: 390 },
  { rpm: 6.0, nm: 340 },
  { rpm: 7.2, nm: 200 },
];

// Target top speed (redline in 6th, drag-balanced) — also the constant
// main.js's camera pull-in imports instead of keeping its own duplicate.
export const TOP_SPEED_MPS = 44.4; // 160 km/h
const SAFETY_MAX_SPEED = TOP_SPEED_MPS * 1.4; // hard ceiling against tuning blowups, not the primary limiter

const TURN_SPEED = 2.5;
const REVERSE_ENGAGE_SPEED = 1.5;   // m/s — must be nearly stopped to (dis)engage R
// Upshift well below redline — with this gearing spread each gear's own
// redline sits comfortably above its upshift point, so the box cycles
// through all 6 gears (rather than lingering in a lower gear whose own
// drag-balance speed never reaches AUTO_UPSHIFT_RPM at all).
const AUTO_UPSHIFT_RPM = 4.5;
const AUTO_DOWNSHIFT_RPM = 2.0;
const SHIFT_COOLDOWN_TIME = 0.25;   // s of clutch slip after any gear change
const CLUTCH_SLIP_MIN = 0.15;       // minimum clutch engagement right after a shift

function clamp01(x) { return Math.min(1, Math.max(0, x)); }
function lerp(a, b, t) { return a + (b - a) * t; }

function torqueAt(rpm) {
  if (rpm <= TORQUE_CURVE[0].rpm) return TORQUE_CURVE[0].nm;
  for (let i = 1; i < TORQUE_CURVE.length; i++) {
    if (rpm <= TORQUE_CURVE[i].rpm) {
      const a = TORQUE_CURVE[i - 1], b = TORQUE_CURVE[i];
      return lerp(a.nm, b.nm, (rpm - a.rpm) / (b.rpm - a.rpm));
    }
  }
  return TORQUE_CURVE[TORQUE_CURVE.length - 1].nm;
}

function createVehicleState() {
  return {
    mass: MASS, wheelRadius: WHEEL_RADIUS, wheelbase: WHEELBASE,
    dragCoeff: DRAG_COEFF, rollingResistance: ROLLING_RESISTANCE, tireGrip: TIRE_GRIP,
    gearRatios: GEAR_RATIOS, reverseRatio: REVERSE_RATIO, finalDrive: FINAL_DRIVE,
    idleRpm: IDLE_RPM, redlineRpm: REDLINE_RPM,
    vx: 0, vz: 0, clutchEngagement: 1, shiftCooldown: 0, _prevGear: 0,
  };
}

function createTransmissionState() {
  return { mode: 'auto', gear: 0, lastShiftAt: 0 };
}

export class DrivingControls {
  constructor() {
    this.keys = { forward: false, backward: false, left: false, right: false, brake: false };
    this._beamToggleQueued = false;
    this._podToggleQueued = false;
    this._upshiftQueued = false;
    this._downshiftQueued = false;
    this._transModeToggleQueued = false;

    this._onKeyDown = (e) => this._handleKey(e, true);
    this._onKeyUp = (e) => this._handleKey(e, false);

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
  }

  /**
   * Returns true if any movement/brake key is currently pressed.
   */
  isDriving() {
    return this.keys.forward || this.keys.backward || this.keys.left || this.keys.right || this.keys.brake;
  }

  _handleKey(e, pressed) {
    switch (e.code) {
      case 'KeyW':
      case 'ArrowUp':
        this.keys.forward = pressed;
        e.preventDefault();
        break;
      case 'KeyS':
      case 'ArrowDown':
        this.keys.backward = pressed; // reverse — see Space for braking
        e.preventDefault();
        break;
      case 'KeyA':
      case 'ArrowLeft':
        this.keys.left = pressed;
        e.preventDefault();
        break;
      case 'KeyD':
      case 'ArrowRight':
        this.keys.right = pressed;
        e.preventDefault();
        break;
      case 'Space':
        this.keys.brake = pressed;
        e.preventDefault();
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        if (pressed && !e.repeat) this._upshiftQueued = true;
        e.preventDefault();
        break;
      case 'ControlLeft':
      case 'ControlRight':
        if (pressed && !e.repeat) this._downshiftQueued = true;
        e.preventDefault();
        break;
      case 'KeyT':
        if (pressed && !e.repeat) this._transModeToggleQueued = true;
        e.preventDefault();
        break;
      case 'KeyH':
        if (pressed && !e.repeat) this._beamToggleQueued = true;
        break;
      case 'KeyP':
        if (pressed && !e.repeat) this._podToggleQueued = true;
        break;
    }
  }

  /**
   * Auto/manual transmission state machine. Reverse is gear -1 in both
   * modes, engaged only once the car is nearly stopped (REVERSE_ENGAGE_SPEED)
   * so holding S while still rolling forward just coasts down under
   * engine-braking rather than teleporting into reverse.
   */
  _updateTransmission(car, prevSpeed, prevRpm) {
    const t = car.userData.transmission ?? (car.userData.transmission = createTransmissionState());
    const prevGear = t.gear;

    if (this._transModeToggleQueued) {
      this._transModeToggleQueued = false;
      t.mode = t.mode === 'auto' ? 'manual' : 'auto';
    }

    const nearStopped = Math.abs(prevSpeed) < REVERSE_ENGAGE_SPEED;
    const throttleHeld = this.keys.forward;
    const reverseHeld = this.keys.backward;

    if (reverseHeld && !throttleHeld) {
      if (nearStopped) t.gear = -1;
      // else: still rolling forward — leave gear as-is. Throttle intent for
      // the current forward gear will be 0 (S isn't W), so the car simply
      // decelerates under engine-braking/drag/rolling-resistance until it
      // drops under the gate and reverse is allowed to latch.
    } else if (t.gear === -1 && throttleHeld) {
      t.gear = nearStopped ? 0 : -1; // can't grind out of reverse at speed either
    }

    if (t.mode === 'manual') {
      if (t.gear !== -1) {
        if (this._upshiftQueued) t.gear = Math.min(t.gear + 1, GEAR_RATIOS.length);
        if (this._downshiftQueued) t.gear = Math.max(t.gear - 1, 0); // floors at
        // Neutral, never auto-drops into R — reverse is only ever entered via
        // the S-key + near-stop gate above, identical in both modes.
      }
    } else if (t.gear >= 0) {
      if (t.gear === 0 && throttleHeld) t.gear = 1; // auto never idles in N while told to go
      if (t.gear >= 1) {
        if (prevRpm > AUTO_UPSHIFT_RPM && throttleHeld && t.gear < GEAR_RATIOS.length) t.gear += 1;
        else if (prevRpm < AUTO_DOWNSHIFT_RPM && !throttleHeld && t.gear > 1) t.gear -= 1;
        // throttleHeld gate on downshift avoids hunting mid-acceleration —
        // only coast-downshifts once the driver lifts off.
      }
    }
    this._upshiftQueued = false;
    this._downshiftQueued = false;

    if (t.gear !== prevGear) t.lastShiftAt = performance.now();
    return t;
  }

  /**
   * Update the car's physics each frame.
   * @param {THREE.Object3D} car  The car group
   * @param {number} dt           Delta time (seconds)
   */
  update(car, dt) {
    if (dt > 0.1) dt = 0.1; // clamp to avoid physics explosions

    const v = car.userData.vehicle ?? (car.userData.vehicle = createVehicleState());
    const prevSpeed = car.userData.speed ?? 0;
    const prevRpm = car.userData.rpm ?? IDLE_RPM;

    // Forward-pedal intent is public (other systems may want to read it);
    // the reverse pedal (S) stays a raw key read below, gear-gated, since it
    // only ever matters while reverse gear is actually engaged.
    car.userData.driverIntent = {
      throttle: this.keys.forward ? 1 : 0,
      brake: this.keys.brake ? 1 : 0,
    };
    const trans = this._updateTransmission(car, prevSpeed, prevRpm);

    // Smoothed steering input (-1..1): keys set the target, the wheel takes a
    // moment to swing there — kills the digital on/off snap of raw key steering.
    const steerTarget = (this.keys.left ? 1 : 0) - (this.keys.right ? 1 : 0);
    let steer = car.userData.steer ?? 0;
    steer += (steerTarget - steer) * Math.min(1, dt * 8);
    car.userData.steer = steer;

    // Steering (only effective when moving). Heading (yaw) is tracked here;
    // the final orientation — heading + terrain pitch/roll + lean — is
    // composed in main.js so the car banks with the contour it's driving
    // over. Speed-sensitive turn authority uses the *previous* frame's speed:
    // heading has to be known before this frame's forces can be projected
    // onto it below, so this is a one-frame lag, imperceptible at simulation
    // rate.
    let heading = car.userData.heading ?? 0;
    const speedFactor = Math.min(Math.abs(prevSpeed) / 3, 1);
    const turnSpeedRatio = Math.min(Math.abs(prevSpeed) / TOP_SPEED_MPS, 1);
    const turnRate = TURN_SPEED * (1.15 - 0.65 * turnSpeedRatio);
    if (speedFactor > 0.05) {
      // Steering geometry reverses the yaw direction when rolling backwards.
      heading += turnRate * dt * speedFactor * steer * (prevSpeed < 0 ? -1 : 1);
    }
    car.userData.heading = heading;

    const fwdX = -Math.sin(heading), fwdZ = -Math.cos(heading);
    const rightX = -fwdZ, rightZ = fwdX;
    const forwardSpeed = v.vx * fwdX + v.vz * fwdZ;
    const lateralSpeed = v.vx * rightX + v.vz * rightZ;

    // ── Engine/gearbox: real torque-curve × gear-ratio force model ─────────
    const gear = trans.gear;
    const ratio = gear === -1 ? v.reverseRatio : gear > 0 ? v.gearRatios[gear - 1] : 0;
    const forwardPedal = this.keys.forward ? 1 : 0;
    const reversePedal = this.keys.backward ? 1 : 0;
    // The accelerator is whichever pedal matches the engaged gear direction —
    // W drives forward gears, S (once reverse is actually engaged) drives R.
    const throttle = gear === -1 ? reversePedal : forwardPedal;

    let rpm;
    if (gear === 0) {
      // Neutral: engine free-revs with throttle, no wheel coupling.
      rpm = Math.min(v.idleRpm + throttle * NEUTRAL_REV_RANGE, v.redlineRpm);
    } else {
      const wheelAngular = forwardSpeed / v.wheelRadius;
      const wheelRpm = Math.abs(wheelAngular * ratio * v.finalDrive) * (60 / (2 * Math.PI)) / 1000;
      // Blend toward an idle/throttle-blip target near a dead stop, where the
      // wheel-speed formula degenerates toward 0 (which would be wrong).
      const idleBlend = clamp01(1 - Math.abs(forwardSpeed) / 0.5);
      rpm = idleBlend > 0
        ? lerp(wheelRpm, v.idleRpm + throttle * STANDSTILL_BLIP_RANGE, idleBlend)
        : wheelRpm;
    }
    car.userData.rpm = rpm;

    // Shift/launch clutch slip: a brief softening of drive torque around any
    // gear change — since Neutral→1st from a stop counts as a change, this
    // also covers launch feel — so the ratio discontinuity doesn't jerk the car.
    if (gear !== v._prevGear) v.shiftCooldown = SHIFT_COOLDOWN_TIME;
    v._prevGear = gear;
    if (v.shiftCooldown > 0) {
      v.shiftCooldown = Math.max(0, v.shiftCooldown - dt);
      v.clutchEngagement = 1 - (v.shiftCooldown / SHIFT_COOLDOWN_TIME) * (1 - CLUTCH_SLIP_MIN);
    } else {
      v.clutchEngagement = 1;
    }

    let engineTorque = 0;
    if (gear !== 0) {
      if (throttle > 0) {
        engineTorque = torqueAt(rpm) * throttle;
        if (rpm >= v.redlineRpm) engineTorque = 0; // rev limiter — self-corrects
                                                    // next frame as rpm is wheel-derived
      } else {
        engineTorque = -ENGINE_BRAKE_COEFF * rpm; // engine braking on lift-off
      }
    }
    const wheelTorque = engineTorque * ratio * v.finalDrive * v.clutchEngagement;
    const driveForce = gear !== 0 ? wheelTorque / v.wheelRadius : 0;

    const brake = car.userData.driverIntent.brake;
    const brakeForce = brake > 0 ? MAX_BRAKE_FORCE * brake : 0;
    const longForce = driveForce
      - Math.sign(forwardSpeed) * brakeForce
      - Math.sign(forwardSpeed) * v.rollingResistance
      - v.dragCoeff * forwardSpeed * Math.abs(forwardSpeed);

    // Lateral tire grip: an arcade spring pulling lateral slip toward zero at
    // a rate capped by tireGrip — a real force now, replacing the old
    // heading-chases-velHeading angle trick, so momentum genuinely carries
    // through corners instead of being approximated.
    const maxLatForce = v.mass * v.tireGrip;
    const latForceNeeded = dt > 0 ? v.mass * (-lateralSpeed / dt) : 0;
    const latForce = Math.max(-maxLatForce, Math.min(maxLatForce, latForceNeeded));

    const ax = (longForce * fwdX + latForce * rightX) / v.mass;
    const az = (longForce * fwdZ + latForce * rightZ) / v.mass;
    v.vx += ax * dt;
    v.vz += az * dt;

    // Braking shouldn't overshoot past a dead stop into the other direction —
    // if it crossed zero this frame, cancel the residual forward component.
    let newForwardSpeed = v.vx * fwdX + v.vz * fwdZ;
    if (brake > 0 && forwardSpeed !== 0 && Math.sign(newForwardSpeed) !== Math.sign(forwardSpeed)) {
      v.vx -= newForwardSpeed * fwdX;
      v.vz -= newForwardSpeed * fwdZ;
    }

    // Deadband: stop creeping at a crawl with no drive/brake input in neutral.
    if (gear === 0 && throttle === 0 && brake === 0 && Math.hypot(v.vx, v.vz) < 0.05) {
      v.vx = 0;
      v.vz = 0;
    }

    // Safety clamp against any tuning blowup — not the primary speed limiter,
    // which now emerges from the torque/gear/drag balance (see TOP_SPEED_MPS).
    const speedMag0 = Math.hypot(v.vx, v.vz);
    if (speedMag0 > SAFETY_MAX_SPEED) {
      const scale = SAFETY_MAX_SPEED / speedMag0;
      v.vx *= scale;
      v.vz *= scale;
    }

    // Move — altitude is handled by the terrain follow in main.js, so keep
    // planar motion independent of slope.
    car.position.x += v.vx * dt;
    car.position.z += v.vz * dt;

    const speedMag = Math.hypot(v.vx, v.vz);
    newForwardSpeed = v.vx * fwdX + v.vz * fwdZ;
    const newSpeed = speedMag < 1e-4 ? 0 : Math.sign(newForwardSpeed) * speedMag;
    car.userData.speed = newSpeed;
    car.userData.velHeading = Math.atan2(-v.vx, -v.vz);

    let slip = heading - car.userData.velHeading;
    slip = Math.atan2(Math.sin(slip), Math.cos(slip)); // shortest arc

    // Body roll in turns + fore/aft pitch under accel/braking (composed onto
    // the orientation in main.js). Nose dives harder than the tail squats.
    car.userData.lean = -steer * 0.05 * speedFactor;
    const longAccel = dt > 0 ? (newSpeed - prevSpeed) / dt : 0;
    const pitchTarget = Math.max(-0.045, Math.min(0.03, longAccel * 0.0018));
    let pitch = car.userData.pitch ?? 0;
    pitch += (pitchTarget - pitch) * Math.min(1, dt * 6);
    car.userData.pitch = pitch;

    // Animate wheels: each entry is a pivot group centred on the axle.
    // Forward is -Z, so a forward-rolling wheel rotates negatively about X
    // (angular speed = v / wheel radius, ~0.33m).
    const wheels = car.userData.wheels ?? [];
    const wheelRotation = -newSpeed * dt * 3;
    for (const w of wheels) {
      w.rotation.x += wheelRotation;
    }

    // Visual steering. Fronts swing up to ~30°, shrinking with speed to match
    // the reduced turn authority. The GTO's four-wheel steering: below ~25 mph
    // the rears counter-phase slightly for a tighter turn; above ~40 mph they
    // crab in the same direction — subtle either way, just like the real car.
    const speedRatio = Math.min(Math.abs(newSpeed) / TOP_SPEED_MPS, 1);
    const frontAngle = steer * 0.52 * (1 - 0.55 * speedRatio);
    const rearBlend = Math.min(Math.max((Math.abs(newSpeed) - 11) / 7, 0), 1);
    const rearRatio = -0.22 * (1 - rearBlend) + 0.1 * rearBlend;
    for (const w of car.userData.frontWheels ?? []) w.rotation.y = frontAngle;
    for (const w of car.userData.rearWheels ?? []) w.rotation.y = frontAngle * rearRatio;

    // Tire smoke + skid marks (read by effects.js): hard braking from speed,
    // or the tail stepping out in a fast corner.
    car.userData.skidding =
      (brake > 0 && Math.abs(newSpeed) > 6) ||
      (Math.abs(slip) > 0.09 && Math.abs(newSpeed) > 12);

    // Lights (only present once the real model has loaded)
    const fx = car.userData.fx;
    if (fx) {
      if (this._beamToggleQueued) {
        this._beamToggleQueued = false;
        fx.toggleBeams();
      }
      if (this._podToggleQueued) {
        this._podToggleQueued = false;
        fx.togglePods();
      }
      fx.setBraking(brake > 0);       // brake lights follow Space now, not S
      fx.setReversing(newSpeed < -0.5); // already keys off actual motion, unchanged
      fx.update(dt);
    }
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
  }
}
