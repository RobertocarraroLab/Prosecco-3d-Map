import * as THREE from 'three';

/**
 * Avatar dei giochi, costruiti con forme semplici (nessun file esterno).
 * Sono alti circa 1 unità: il gioco li scala per mantenerli della stessa dimensione sullo schermo.
 */
export interface Avatar { obj: THREE.Group; animate(dt: number, speed: number): void; }

const mat = (color: number, emissive = 0.25) =>
  new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: emissive, roughness: 0.45, metalness: 0.15 });

/** Drone a quattro eliche, con luce di posizione: sorvola il territorio. */
export function makeDrone(): Avatar {
  const g = new THREE.Group();
  g.name = 'Avatar_Drone';
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.22, 0.7), mat(0x2f3a40, 0.15));
  g.add(body);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), mat(0xf2b134, 0.4));
  dome.position.y = 0.11;
  g.add(dome);
  const rotors: THREE.Object3D[] = [];
  for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.06, 0.08), mat(0x2f3a40, 0.1));
    arm.position.set(x * 0.36, 0, z * 0.36);
    arm.rotation.y = Math.atan2(z, x) * -1;
    g.add(arm);
    const hub = new THREE.Group();
    hub.position.set(x * 0.68, 0.1, z * 0.68);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.015, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false }));
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.02, 0.06), mat(0x111111, 0));
    hub.add(disc, blade);
    g.add(hub);
    rotors.push(blade);
  }
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff4040 }));
  led.position.set(0, -0.05, 0.38);
  g.add(led);
  let t = 0;
  return {
    obj: g,
    animate(dt) {
      t += dt;
      for (const r of rotors) r.rotation.y += dt * 40;
      g.position.y += Math.sin(t * 2.2) * 0.04;          // leggero ondeggiamento in volo
      g.rotation.z = Math.sin(t * 1.3) * 0.05;
      (led.material as THREE.MeshBasicMaterial).color.setHex(Math.sin(t * 6) > 0 ? 0xff4040 : 0x501010);
    },
  };
}

/** Bicicletta con ciclista: percorre gli itinerari. L'asse di marcia è -Z. */
export function makeBike(color = 0xf2b134): Avatar {
  const g = new THREE.Group();
  g.name = 'Avatar_Bici';
  const dark = mat(0x22292d, 0.1);
  const wheels: THREE.Mesh[] = [];
  for (const z of [-0.45, 0.45]) {
    const w = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.045, 8, 24), dark);
    w.rotation.y = Math.PI / 2;
    w.position.set(0, 0.28, z);
    g.add(w);
    wheels.push(w);
  }
  const frameM = mat(color, 0.35);
  const bar = (a: THREE.Vector3, b: THREE.Vector3, r = 0.035) => {
    const d = b.clone().sub(a);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d.length(), 6), frameM);
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    g.add(m);
  };
  const rear = new THREE.Vector3(0, 0.28, 0.45), front = new THREE.Vector3(0, 0.28, -0.45);
  const seat = new THREE.Vector3(0, 0.62, 0.18), head = new THREE.Vector3(0, 0.66, -0.32), crank = new THREE.Vector3(0, 0.3, 0);
  bar(rear, seat); bar(seat, head); bar(head, front); bar(crank, seat); bar(crank, rear); bar(crank, head);
  // ciclista
  const rider = mat(0xffffff, 0.2);
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.3, 4, 8), mat(0xd64a3a, 0.3));
  torso.position.set(0, 0.86, 0);
  torso.rotation.x = -0.6;
  g.add(torso);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), rider);
  helmet.position.set(0, 1.08, -0.2);
  g.add(helmet);
  const legs = new THREE.Group();
  legs.position.copy(crank);
  for (const s of [1, -1]) {
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.38, 4, 6), mat(0x2f3a40, 0.1));
    leg.position.set(s * 0.09, 0.2, s * 0.1);
    leg.rotation.x = s * 0.5;
    legs.add(leg);
  }
  g.add(legs);
  return {
    obj: g,
    animate(dt, speed) {
      const spin = dt * Math.min(speed, 400) * 0.05;
      for (const w of wheels) w.rotation.x -= spin;
      legs.rotation.x -= spin * 0.6;
    },
  };
}

/** Automobile stilizzata (muso verso -z): percorre gli itinerari creati dall'utente. */
export function makeCar(color = 0xd6453a): Avatar {
  const g = new THREE.Group();
  g.name = 'Avatar_Auto';
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 1), mat(color, 0.3));
  body.position.y = 0.24;
  g.add(body);
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.2, 0.5), mat(0xe9eef0, 0.15));
  cabin.position.set(0, 0.45, 0.06);
  g.add(cabin);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(0.43, 0.13, 0.36), mat(0x2b3f4a, 0.05));
  glass.position.set(0, 0.47, 0.04);
  g.add(glass);
  const wheels: THREE.Mesh[] = [];
  const dark = mat(0x1d2326, 0.05);
  for (const x of [-0.26, 0.26]) for (const z of [-0.32, 0.32]) {
    const w = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.08, 14), dark);
    w.rotation.z = Math.PI / 2;
    w.position.set(x, 0.12, z);
    g.add(w);
    wheels.push(w);
  }
  for (const x of [-0.16, 0.16]) {
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.05, 0.02), new THREE.MeshBasicMaterial({ color: 0xfff3c4 }));
    l.position.set(x, 0.27, -0.51);
    g.add(l);
  }
  return {
    obj: g,
    animate(dt, speed) { for (const w of wheels) w.rotation.x -= dt * Math.min(speed, 400) * 0.05; },
  };
}

/** Anello luminoso che pulsa: segnala un luogo da trovare o da toccare. */
export function makeBeacon(color = 0xf2b134): THREE.Group {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.75, 1, 40),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2;
  const glow = new THREE.Mesh(new THREE.CircleGeometry(0.75, 40),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
  glow.rotation.x = -Math.PI / 2;
  g.add(ring, glow);
  g.renderOrder = 4;
  return g;
}
