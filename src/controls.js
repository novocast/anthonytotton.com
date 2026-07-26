import * as THREE from 'three';

/**
 * Simple driving controls.
 *
 * Physics model:
 *  - Acceleration / braking
 *  - Steering that only works when moving
 *  - Friction slows the car down
 *  - Speed is capped
 */

export class DrivingControls {
  constructor() {
    this.keys = { forward: false, backward: false, left: false, right: false };
    this._headlightToggleQueued = false;

    this._onKeyDown = (e) => this._handleKey(e, true);
    this._onKeyUp = (e) => this._handleKey(e, false);

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
  }

  /**
   * Returns true if any movement key is currently pressed.
   */
  isDriving() {
    return this.keys.forward || this.keys.backward || this.keys.left || this.keys.right;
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
        this.keys.backward = pressed;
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
      case 'KeyH':
        if (pressed && !e.repeat) this._headlightToggleQueued = true;
        break;
    }
  }

  /**
   * Update the car's physics each frame.
   * @param {THREE.Object3D} car  The car group
   * @param {number} dt           Delta time (seconds)
   */
  update(car, dt) {
    if (dt > 0.1) dt = 0.1; // clamp to avoid physics explosions

    const speed = car.userData.speed ?? 0;
    const maxSpeed = 44.4; // 160 km/h
    const acceleration = 53;
    const braking = 62;
    const friction = 10;
    const turnSpeed = 2.5;

    let accel = 0;

    if (this.keys.forward) {
      accel += acceleration;
    }
    if (this.keys.backward) {
      accel -= braking;
    }

    // Apply friction when not accelerating
    if (!this.keys.forward && !this.keys.backward) {
      if (Math.abs(speed) < 0.1) {
        accel = 0;
        car.userData.speed = 0;
      } else {
        accel = -Math.sign(speed) * friction;
      }
    }

    let newSpeed = speed + accel * dt;
    // Clamp
    if (newSpeed > maxSpeed) newSpeed = maxSpeed;
    if (newSpeed < -maxSpeed * 0.4) newSpeed = -maxSpeed * 0.4;

    car.userData.speed = newSpeed;

    // Smoothed steering input (-1..1): keys set the target, the wheel takes a
    // moment to swing there — kills the digital on/off snap of raw key steering.
    const steerTarget = (this.keys.left ? 1 : 0) - (this.keys.right ? 1 : 0);
    let steer = car.userData.steer ?? 0;
    steer += (steerTarget - steer) * Math.min(1, dt * 8);
    car.userData.steer = steer;

    // Steering (only effective when moving). Heading (yaw) is tracked here; the
    // final orientation — heading + terrain pitch/roll + lean — is composed in
    // main.js so the car banks with the contour it's driving over.
    // Speed-sensitive: full lock authority near standstill, roughly half at
    // top speed, so the car is nimble in town but stable on the straights.
    let heading = car.userData.heading ?? 0;
    const speedFactor = Math.min(Math.abs(newSpeed) / 3, 1);
    const speedRatio = Math.min(Math.abs(newSpeed) / maxSpeed, 1);
    const turnRate = turnSpeed * (1.15 - 0.65 * speedRatio);
    if (speedFactor > 0.05) {
      // Steering geometry reverses the yaw direction when rolling backwards.
      heading += turnRate * dt * speedFactor * steer * (newSpeed < 0 ? -1 : 1);
    }
    car.userData.heading = heading;

    // Lateral slip: the velocity direction chases the chassis heading at a
    // grip rate that falls off with speed, so fast corners drift wide while
    // parking-lot turns stay planted.
    let velHeading = car.userData.velHeading ?? heading;
    let slip = heading - velHeading;
    slip = Math.atan2(Math.sin(slip), Math.cos(slip)); // shortest arc
    const grip = 14 - 9.5 * speedRatio;
    velHeading = heading - slip * Math.max(0, 1 - grip * dt);
    if (Math.abs(newSpeed) < 1) velHeading = heading; // no slip at crawl
    car.userData.velHeading = velHeading;

    // Move along the (flat) velocity heading — altitude is handled by the
    // terrain follow in main.js, so keep planar motion independent of slope.
    car.position.x += -Math.sin(velHeading) * newSpeed * dt;
    car.position.z += -Math.cos(velHeading) * newSpeed * dt;

    // Body roll in turns + fore/aft pitch under accel/braking (composed onto
    // the orientation in main.js). Nose dives harder than the tail squats.
    car.userData.lean = -steer * 0.05 * speedFactor;
    const longAccel = dt > 0 ? (newSpeed - speed) / dt : 0;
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
    const frontAngle = steer * 0.52 * (1 - 0.55 * speedRatio);
    const rearBlend = Math.min(Math.max((Math.abs(newSpeed) - 11) / 7, 0), 1);
    const rearRatio = -0.22 * (1 - rearBlend) + 0.1 * rearBlend;
    for (const w of car.userData.frontWheels ?? []) w.rotation.y = frontAngle;
    for (const w of car.userData.rearWheels ?? []) w.rotation.y = frontAngle * rearRatio;

    // Tire smoke + skid marks (read by effects.js): hard braking from speed,
    // or the tail stepping out in a fast corner.
    car.userData.skidding =
      (this.keys.backward && newSpeed > 6) ||
      (Math.abs(slip) > 0.09 && Math.abs(newSpeed) > 12);

    // Lights (only present once the real model has loaded)
    const fx = car.userData.fx;
    if (fx) {
      if (this._headlightToggleQueued) {
        this._headlightToggleQueued = false;
        fx.toggleHeadlights();
      }
      fx.setBraking(this.keys.backward);
      fx.setReversing(newSpeed < -0.5);
      fx.update(dt);
    }
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
  }
}
