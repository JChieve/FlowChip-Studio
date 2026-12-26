import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  Eye,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Sparkles,
} from 'lucide-react';
import { PreviewData, PreviewShape, SimField3DData } from '../types';

export type SimColorMapName = 'turbo' | 'viridis' | 'jet' | 'coolwarm';

export interface SimCanvas3DProps {
  fieldData: SimField3DData;
  previewData?: PreviewData | null;
  versionLabel: string;
  simField: 'velocity' | 'pressure' | 'streamlines';
  onChangeSimField: (field: 'velocity' | 'pressure' | 'streamlines') => void;
  onSwitchTo2D: () => void;
}

interface ProbeReading {
  xUm: number;
  yUm: number;
  zUm: number;
  velMmS: number;
  presPa: number;
}

const COLOR_STOPS: Record<SimColorMapName, [number, number, number][]> = {
  turbo: [
    [0.189, 0.071, 0.232],
    [0.251, 0.365, 0.878],
    [0.114, 0.725, 0.847],
    [0.451, 0.922, 0.431],
    [0.957, 0.824, 0.165],
    [0.961, 0.396, 0.114],
    [0.478, 0.016, 0.012],
  ],
  viridis: [
    [0.267, 0.005, 0.329],
    [0.282, 0.141, 0.458],
    [0.207, 0.372, 0.553],
    [0.128, 0.567, 0.551],
    [0.369, 0.789, 0.383],
    [0.993, 0.906, 0.144],
  ],
  jet: [
    [0.0, 0.0, 0.55],
    [0.0, 0.35, 1.0],
    [0.0, 0.88, 0.95],
    [0.5, 1.0, 0.3],
    [1.0, 0.78, 0.0],
    [1.0, 0.2, 0.0],
    [0.55, 0.0, 0.0],
  ],
  coolwarm: [
    [0.23, 0.299, 0.754],
    [0.44, 0.57, 0.95],
    [0.75, 0.83, 0.95],
    [0.87, 0.87, 0.87],
    [0.96, 0.74, 0.62],
    [0.89, 0.42, 0.33],
    [0.706, 0.016, 0.15],
  ],
};

function sampleColorMap(name: SimColorMapName, tRaw: number): [number, number, number] {
  const stops = COLOR_STOPS[name];
  const t = Math.max(0, Math.min(1, Number.isFinite(tRaw) ? tRaw : 0));
  const scaled = t * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return [
    a[0] + (b[0] - a[0]) * f,
    a[1] + (b[1] - a[1]) * f,
    a[2] + (b[2] - a[2]) * f,
  ];
}

function buildCssGradient(name: SimColorMapName): string {
  const stops = COLOR_STOPS[name]
    .map((rgb, idx, arr) => {
      const pct = Math.round((idx / (arr.length - 1)) * 100);
      return `rgb(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)}) ${pct}%`;
    })
    .join(', ');
  return `linear-gradient(90deg, ${stops})`;
}

function normalizePreviewShapes(previewData?: PreviewData | null): PreviewShape[] {
  if (!previewData) return [];
  if (Array.isArray(previewData.shapes) && previewData.shapes.length > 0) {
    return previewData.shapes
      .filter((s) => Array.isArray(s?.exterior) && s.exterior.length >= 3)
      .map((s) => ({
        exterior: s.exterior,
        holes: Array.isArray(s.holes)
          ? s.holes.filter((h) => Array.isArray(h) && h.length >= 3)
          : [],
      }));
  }
  if (Array.isArray(previewData.outlines) && previewData.outlines.length > 0) {
    return previewData.outlines
      .filter((poly) => Array.isArray(poly) && poly.length >= 3)
      .map((exterior) => ({ exterior, holes: [] }));
  }
  if (Array.isArray(previewData.outline) && previewData.outline.length >= 3) {
    return [{ exterior: previewData.outline, holes: [] }];
  }
  return [];
}

export const SimCanvas3D: React.FC<SimCanvas3DProps> = ({
  fieldData,
  previewData,
  versionLabel,
  simField,
  onChangeSimField,
  onSwitchTo2D,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const clipPlaneRef = useRef<THREE.Plane>(new THREE.Plane(new THREE.Vector3(-1, 0, 0), 100));
  const animateFlowRef = useRef<boolean>(true);
  const meshRef = useRef<THREE.Mesh | null>(null);

  const [colorMap, setColorMap] = useState<SimColorMapName>('turbo');
  const [zScale, setZScale] = useState<1 | 3 | 5 | 10>(3);
  const [showShell, setShowShell] = useState<boolean>(true);
  const [showStreamOverlay, setShowStreamOverlay] = useState<boolean>(false);
  const [animateFlow, setAnimateFlow] = useState<boolean>(true);
  const [clipAxis, setClipAxis] = useState<'none' | 'x' | 'y'>('none');
  const [clipRatio, setClipRatio] = useState<number>(0.65);
  const [probe, setProbe] = useState<ProbeReading | null>(null);

  useEffect(() => {
    animateFlowRef.current = animateFlow;
  }, [animateFlow]);

  const coordTransform = useMemo(() => {
    const [minX, minY, minZ] = fieldData.bounds_um.min;
    const [maxX, maxY, maxZ] = fieldData.bounds_um.max;
    const spanX = Math.max(maxX - minX, 100);
    const spanY = Math.max(maxY - minY, 100);
    const spanMax = Math.max(spanX, spanY);
    const scale = 6.2 / spanMax;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const hUm = Math.max(fieldData.channel_height_um || maxZ - minZ || 50, 10);
    return {
      minX,
      maxX,
      minY,
      maxY,
      cx,
      cy,
      scale,
      hUm,
      halfSceneX: (spanX * scale) / 2,
      halfSceneZ: (spanY * scale) / 2,
    };
  }, [fieldData]);

  // Update clipping plane dynamically without rebuilding scene
  useEffect(() => {
    const plane = clipPlaneRef.current;
    if (clipAxis === 'none') {
      plane.set(new THREE.Vector3(-1, 0, 0), 1e4);
    } else if (clipAxis === 'x') {
      const worldX = -coordTransform.halfSceneX + clipRatio * coordTransform.halfSceneX * 2;
      plane.set(new THREE.Vector3(-1, 0, 0), worldX);
    } else {
      const worldZ = -coordTransform.halfSceneZ + clipRatio * coordTransform.halfSceneZ * 2;
      plane.set(new THREE.Vector3(0, 0, -1), worldZ);
    }
  }, [clipAxis, clipRatio, coordTransform]);

  const scalarMeta = useMemo(() => {
    if (simField === 'pressure') {
      const [lo, hi] = fieldData.pressure_range_pa;
      return {
        label: '压力分布',
        unit: 'Pa',
        min: lo,
        max: hi,
        format: (v: number) => (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2)),
      };
    }
    const [lo, hi] = fieldData.velocity_range_m_s;
    return {
      label: simField === 'streamlines' ? '3D 流线速度' : '速度幅值',
      unit: 'mm/s',
      min: lo * 1000,
      max: hi * 1000,
      format: (v: number) => (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2)),
    };
  }, [fieldData, simField]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = Math.max(container.clientWidth, 300);
    const height = Math.max(container.clientHeight, 260);

    const scene = new THREE.Scene();
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.localClippingEnabled = true;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmrem.fromScene(roomEnv, 0.04);
    const envTex = envRT.texture;
    (roomEnv as unknown as { dispose?: () => void }).dispose?.();
    scene.environment = envTex;

    const camera = new THREE.PerspectiveCamera(38, width / height, 0.02, 120);
    camera.position.set(5.0, 4.6, 5.2);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.minDistance = 0.25;
    controls.maxDistance = 28.0;
    controls.maxPolarAngle = Math.PI * 0.49;
    controlsRef.current = controls;

    scene.add(new THREE.AmbientLight(0xdbeafe, 0.65));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.2);
    keyLight.position.set(6, 10, 6);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.75);
    rimLight.position.set(-6, 5, -5);
    scene.add(rimLight);

    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];

    const grid = new THREE.GridHelper(14, 28, 0x1e3a5f, 0x0f2238);
    grid.position.y = -0.02;
    scene.add(grid);
    geometries.push(grid.geometry);
    if (Array.isArray(grid.material)) materials.push(...grid.material);
    else materials.push(grid.material);

    const { cx, cy, scale, hUm } = coordTransform;
    const zDisplayScale = scale * zScale;
    const clippingPlanes = [clipPlaneRef.current];

    // 1. Field scalar mesh
    const rawPos = fieldData.mesh.positions;
    const rawIdx = fieldData.mesh.indices;
    const rawVel = fieldData.mesh.velocity;
    const rawPres = fieldData.mesh.pressure;
    const vertCount = Math.floor(rawPos.length / 3);
    meshRef.current = null;

    if (vertCount > 0 && rawIdx.length >= 3) {
      const positions = new Float32Array(vertCount * 3);
      const colors = new Float32Array(vertCount * 3);
      const isPressure = simField === 'pressure';
      const [lo, hi] = isPressure ? fieldData.pressure_range_pa : fieldData.velocity_range_m_s;
      const denom = Math.max(hi - lo, 1e-12);

      for (let i = 0; i < vertCount; i++) {
        const xUm = rawPos[i * 3];
        const yUm = rawPos[i * 3 + 1];
        const zUm = rawPos[i * 3 + 2];
        // Map COMSOL (x, y, z) -> Three.js (x, z_up, -y) to match ChipCanvas3D
        positions[i * 3] = (xUm - cx) * scale;
        positions[i * 3 + 1] = zUm * zDisplayScale;
        positions[i * 3 + 2] = -(yUm - cy) * scale;

        const val = isPressure ? (rawPres[i] ?? 0) : (rawVel[i] ?? 0);
        const [r, g, b] = sampleColorMap(colorMap, (val - lo) / denom);
        colors[i * 3] = r;
        colors[i * 3 + 1] = g;
        colors[i * 3 + 2] = b;
      }

      const fieldGeom = new THREE.BufferGeometry();
      fieldGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      fieldGeom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      fieldGeom.setIndex(rawIdx);
      fieldGeom.computeVertexNormals();
      geometries.push(fieldGeom);

      const fieldMat = new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        transparent: simField === 'streamlines',
        opacity: simField === 'streamlines' ? 0.28 : 1.0,
        clippingPlanes,
      });
      materials.push(fieldMat);

      const fieldMesh = new THREE.Mesh(fieldGeom, fieldMat);
      scene.add(fieldMesh);
      meshRef.current = fieldMesh;
    }

    // 2. Translucent 3D channel walls from previewData
    if (showShell) {
      const shapes = normalizePreviewShapes(previewData);
      const extrudeDepth = Math.max(hUm * zDisplayScale, 0.06);
      const shellMat = new THREE.MeshPhysicalMaterial({
        color: 0x93c5fd,
        transparent: true,
        opacity: 0.14,
        roughness: 0.15,
        metalness: 0.0,
        depthWrite: false,
        side: THREE.DoubleSide,
        clippingPlanes,
      });
      const edgeMat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.35,
        clippingPlanes,
      });
      materials.push(shellMat, edgeMat);

      for (const s of shapes) {
        const shape = new THREE.Shape();
        s.exterior.forEach(([x, y], idx) => {
          const sx = (x - cx) * scale;
          const sy = (y - cy) * scale;
          if (idx === 0) shape.moveTo(sx, sy);
          else shape.lineTo(sx, sy);
        });
        shape.closePath();

        for (const hole of s.holes) {
          const holePath = new THREE.Path();
          hole.forEach(([x, y], idx) => {
            const sx = (x - cx) * scale;
            const sy = (y - cy) * scale;
            if (idx === 0) holePath.moveTo(sx, sy);
            else holePath.lineTo(sx, sy);
          });
          holePath.closePath();
          shape.holes.push(holePath);
        }

        const extrudeGeom = new THREE.ExtrudeGeometry(shape, {
          depth: extrudeDepth,
          bevelEnabled: false,
          curveSegments: 12,
        });
        // Rotate so shape XY lies on Three.js XZ (with +Y_comsol -> -Z_three) and extrudes upward along +Y_three
        extrudeGeom.rotateX(-Math.PI / 2);
        geometries.push(extrudeGeom);

        const shellMesh = new THREE.Mesh(extrudeGeom, shellMat);
        scene.add(shellMesh);

        const edgesGeom = new THREE.EdgesGeometry(extrudeGeom, 28);
        geometries.push(edgesGeom);
        scene.add(new THREE.LineSegments(edgesGeom, edgeMat));
      }
    }

    // 3. 3D Streamlines + animated flow particles
    interface StreamTrack {
      points: THREE.Vector3[];
      vels: number[];
      t: number;
      speed: number;
    }
    const streamTracks: StreamTrack[] = [];
    const shouldRenderStreams =
      (simField === 'streamlines' || showStreamOverlay) && fieldData.streamlines.length > 0;

    let particlePoints: THREE.Points | null = null;
    let particlePositions: Float32Array | null = null;

    if (shouldRenderStreams) {
      const [vLo, vHi] = fieldData.velocity_range_m_s;
      const vDenom = Math.max(vHi - vLo, 1e-12);
      const liftY = simField === 'streamlines' ? 0.006 : 0.008;
      // Split any concatenated streamline when consecutive points jump abnormally far
      const spanMaxUm = Math.max(
        coordTransform.maxX - coordTransform.minX,
        coordTransform.maxY - coordTransform.minY,
        200
      );
      const maxJumpSq = Math.pow(Math.max(spanMaxUm * 0.035, hUm * 2.5, 140), 2);
      const cleanLines: number[][][] = [];

      for (const rawLine of fieldData.streamlines) {
        if (rawLine.length < 2) continue;
        let seg: number[][] = [rawLine[0]];
        for (let i = 1; i < rawLine.length; i++) {
          const prev = rawLine[i - 1];
          const curr = rawLine[i];
          const dx = curr[0] - prev[0];
          const dy = curr[1] - prev[1];
          const dz = curr[2] - prev[2];
          if (dx * dx + dy * dy + dz * dz > maxJumpSq) {
            if (seg.length >= 3) cleanLines.push(seg);
            seg = [curr];
          } else {
            seg.push(curr);
          }
        }
        if (seg.length >= 3) cleanLines.push(seg);
      }

      // Limit total rendered streamlines and downsample each for smooth 60fps performance
      const maxLines = 48;
      const maxPtsPerLine = 96;
      const stride = cleanLines.length > maxLines ? cleanLines.length / maxLines : 1;
      const selectedLines: number[][][] = [];
      for (let i = 0; i < Math.min(cleanLines.length, maxLines); i++) {
        const src = cleanLines[Math.min(cleanLines.length - 1, Math.floor(i * stride))];
        if (src.length <= maxPtsPerLine) {
          selectedLines.push(src);
        } else {
          const sampled: number[][] = [];
          const step = (src.length - 1) / (maxPtsPerLine - 1);
          for (let j = 0; j < maxPtsPerLine; j++) {
            sampled.push(src[Math.round(j * step)]);
          }
          selectedLines.push(sampled);
        }
      }

      const hasValidStreamVel = selectedLines.some((l) => l.some((p) => p[3] > vLo + 1e-12));

      for (const line of selectedLines) {
        if (line.length < 2) continue;
        const pts: THREE.Vector3[] = [];
        const vels: number[] = [];
        const linePos = new Float32Array(line.length * 3);
        const lineCol = new Float32Array(line.length * 3);

        for (let i = 0; i < line.length; i++) {
          const [xUm, yUm, zUm, vel] = line[i];
          const px = (xUm - cx) * scale;
          const py = zUm * zDisplayScale + liftY;
          const pz = -(yUm - cy) * scale;
          pts.push(new THREE.Vector3(px, py, pz));
          vels.push(vel);
          linePos[i * 3] = px;
          linePos[i * 3 + 1] = py;
          linePos[i * 3 + 2] = pz;

          const t = hasValidStreamVel ? (vel - vLo) / vDenom : i / Math.max(line.length - 1, 1);
          const [r, g, b] = hasValidStreamVel
            ? sampleColorMap(colorMap, t)
            : [0.22 + 0.16 * (1 - t), 0.74 + 0.18 * (1 - t), 0.97];
          lineCol[i * 3] = r;
          lineCol[i * 3 + 1] = g;
          lineCol[i * 3 + 2] = b;
        }

        const lineGeom = new THREE.BufferGeometry();
        lineGeom.setAttribute('position', new THREE.BufferAttribute(linePos, 3));
        lineGeom.setAttribute('color', new THREE.BufferAttribute(lineCol, 3));
        geometries.push(lineGeom);

        const lineMat = new THREE.LineBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: simField === 'streamlines' ? 0.92 : 0.72,
          clippingPlanes,
        });
        materials.push(lineMat);
        scene.add(new THREE.Line(lineGeom, lineMat));

        // Seed 2 particles per streamline at staggered phases
        for (let k = 0; k < 2; k++) {
          const midVel = vels[Math.floor(vels.length / 2)] ?? vLo;
          const rel = hasValidStreamVel ? Math.max(0, Math.min(1, (midVel - vLo) / vDenom)) : 0.5;
          streamTracks.push({
            points: pts,
            vels,
            t: (k * 0.5 + (streamTracks.length % 7) * 0.07) % 1,
            speed: 0.12 + 0.14 * rel,
          });
        }
      }

      if (streamTracks.length > 0) {
        particlePositions = new Float32Array(streamTracks.length * 3);
        const pGeom = new THREE.BufferGeometry();
        pGeom.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3));
        geometries.push(pGeom);

        const pMat = new THREE.PointsMaterial({
          color: 0xffffff,
          size: simField === 'streamlines' ? 0.085 : 0.06,
          transparent: true,
          opacity: 0.92,
          sizeAttenuation: true,
          clippingPlanes,
        });
        materials.push(pMat);
        particlePoints = new THREE.Points(pGeom, pMat);
        scene.add(particlePoints);
      }
    }

    // 4. Hover probe marker
    const probeGeom = new THREE.SphereGeometry(0.055, 16, 16);
    const probeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    geometries.push(probeGeom);
    materials.push(probeMat);
    const probeMarker = new THREE.Mesh(probeGeom, probeMat);
    probeMarker.visible = false;
    scene.add(probeMarker);

    // Raycaster for hover inspection
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const bary = new THREE.Vector3();
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();

    let probeRafId = 0;
    let lastPointerEvent: PointerEvent | null = null;

    const runPointerProbe = () => {
      probeRafId = 0;
      const e = lastPointerEvent;
      if (!e || !meshRef.current) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObject(meshRef.current, false);
      const hit = hits.find((h) => clipPlaneRef.current.distanceToPoint(h.point) >= 0);
      if (!hit || !hit.face) {
        probeMarker.visible = false;
        setProbe(null);
        return;
      }
      probeMarker.position.copy(hit.point);
      probeMarker.visible = true;

      const { a, b, c } = hit.face;
      const posAttr = meshRef.current.geometry.getAttribute('position');
      vA.fromBufferAttribute(posAttr, a);
      vB.fromBufferAttribute(posAttr, b);
      vC.fromBufferAttribute(posAttr, c);
      THREE.Triangle.getBarycoord(hit.point, vA, vB, vC, bary);

      const wa = Math.max(0, bary.x);
      const wb = Math.max(0, bary.y);
      const wc = Math.max(0, bary.z);
      const wSum = Math.max(wa + wb + wc, 1e-9);
      const na = wa / wSum;
      const nb = wb / wSum;
      const nc = wc / wSum;

      const xUm = rawPos[a * 3] * na + rawPos[b * 3] * nb + rawPos[c * 3] * nc;
      const yUm = rawPos[a * 3 + 1] * na + rawPos[b * 3 + 1] * nb + rawPos[c * 3 + 1] * nc;
      const zUm = rawPos[a * 3 + 2] * na + rawPos[b * 3 + 2] * nb + rawPos[c * 3 + 2] * nc;
      const velMS = (rawVel[a] ?? 0) * na + (rawVel[b] ?? 0) * nb + (rawVel[c] ?? 0) * nc;
      const presPa = (rawPres[a] ?? 0) * na + (rawPres[b] ?? 0) * nb + (rawPres[c] ?? 0) * nc;

      setProbe({
        xUm,
        yUm,
        zUm,
        velMmS: velMS * 1000,
        presPa,
      });
    };

    const onPointerMove = (e: PointerEvent) => {
      lastPointerEvent = e;
      if (!probeRafId) {
        probeRafId = requestAnimationFrame(runPointerProbe);
      }
    };

    const onPointerLeave = () => {
      lastPointerEvent = null;
      if (probeRafId) {
        cancelAnimationFrame(probeRafId);
        probeRafId = 0;
      }
      probeMarker.visible = false;
      setProbe(null);
    };

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);

    let animId = 0;
    let lastTime = performance.now();

    const animate = (nowMs: number) => {
      animId = requestAnimationFrame(animate);
      const dt = Math.min((nowMs - lastTime) / 1000, 0.1);
      lastTime = nowMs;

      if (particlePoints && particlePositions && streamTracks.length > 0) {
        for (let i = 0; i < streamTracks.length; i++) {
          const track = streamTracks[i];
          if (animateFlowRef.current) {
            track.t = (track.t + dt * track.speed) % 1;
          }
          const idxFloat = track.t * (track.points.length - 1);
          const idx0 = Math.floor(idxFloat);
          const idx1 = Math.min(track.points.length - 1, idx0 + 1);
          const f = idxFloat - idx0;
          const p0 = track.points[idx0];
          const p1 = track.points[idx1];
          particlePositions[i * 3] = p0.x + (p1.x - p0.x) * f;
          particlePositions[i * 3 + 1] = p0.y + (p1.y - p0.y) * f;
          particlePositions[i * 3 + 2] = p0.z + (p1.z - p0.z) * f;
        }
        particlePoints.geometry.getAttribute('position').needsUpdate = true;
      }

      controls.update();
      renderer.render(scene, camera);
    };
    animId = requestAnimationFrame(animate);

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(container.clientWidth, 300);
      const h = Math.max(container.clientHeight, 260);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    return () => {
      cancelAnimationFrame(animId);
      if (probeRafId) cancelAnimationFrame(probeRafId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      controls.dispose();
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      envRT.dispose();
      envTex.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      container.innerHTML = '';
      cameraRef.current = null;
      controlsRef.current = null;
    };
  }, [fieldData, previewData, simField, colorMap, zScale, showShell, showStreamOverlay, coordTransform]);

  const handleResetView = () => {
    if (!cameraRef.current || !controlsRef.current) return;
    cameraRef.current.position.set(5.0, 4.6, 5.2);
    controlsRef.current.target.set(0, 0, 0);
    controlsRef.current.update();
  };

  const midVal = (scalarMeta.min + scalarMeta.max) / 2;

  return (
    <div className="canvas canvas-3d">
      <div ref={mountRef} className="canvas-3d-mount" />

      <div className="canvas-info">
        <span className="badge badge-3d">
          COMSOL 3D 交互 · {fieldData.dimension} · {versionLabel}
        </span>
        <div style={{ display: 'inline-flex', gap: 4 }}>
          {(['velocity', 'pressure', 'streamlines'] as const).map((f) => (
            <button
              key={f}
              type="button"
              style={{ cursor: 'pointer' }}
              className={`badge ${simField === f ? 'badge-accent' : 'badge-3d'}`}
              onClick={() => onChangeSimField(f)}
            >
              {f === 'velocity' ? '速度场' : f === 'pressure' ? '压力场' : '3D 流线'}
            </button>
          ))}
        </div>
      </div>

      <div className="canvas-mode-switch dark">
        <button type="button" onClick={onSwitchTo2D}>
          2D
        </button>
        <button type="button" className="active">
          3D
        </button>
      </div>

      {/* Hover physical probe readout */}
      {probe && (
        <div
          style={{
            position: 'absolute',
            left: 12,
            top: 48,
            zIndex: 12,
            background: 'rgba(15, 23, 42, 0.86)',
            color: '#f8fafc',
            border: '1px solid rgba(56, 189, 248, 0.4)',
            borderRadius: 10,
            padding: '8px 11px',
            fontSize: 11.5,
            lineHeight: 1.55,
            backdropFilter: 'blur(8px)',
            pointerEvents: 'none',
          }}
        >
          <div className="mono" style={{ color: '#94a3b8', fontSize: 10.5 }}>
            ({probe.xUm.toFixed(0)}, {probe.yUm.toFixed(0)}, {probe.zUm.toFixed(1)}) μm
          </div>
          <div>
            流速：<strong className="mono">{probe.velMmS.toFixed(2)} mm/s</strong>
          </div>
          <div>
            压力：<strong className="mono">{probe.presPa.toFixed(2)} Pa</strong>
          </div>
        </div>
      )}

      {/* Colorbar legend */}
      <div
        style={{
          position: 'absolute',
          left: 12,
          bottom: 12,
          zIndex: 10,
          background: 'rgba(15, 23, 42, 0.82)',
          color: '#e2e8f0',
          border: '1px solid rgba(148, 163, 184, 0.25)',
          borderRadius: 10,
          padding: '7px 10px',
          minWidth: 185,
          backdropFilter: 'blur(8px)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, gap: 8 }}>
          <span style={{ fontSize: 11, fontWeight: 600 }}>
            {scalarMeta.label} ({scalarMeta.unit})
          </span>
          <select
            aria-label="选择色标"
            value={colorMap}
            onChange={(e) => setColorMap(e.target.value as SimColorMapName)}
            style={{
              background: 'rgba(30, 41, 59, 0.9)',
              color: '#e2e8f0',
              border: '1px solid rgba(148, 163, 184, 0.3)',
              borderRadius: 6,
              fontSize: 10.5,
              padding: '1px 4px',
            }}
          >
            <option value="turbo">Turbo</option>
            <option value="viridis">Viridis</option>
            <option value="jet">Jet</option>
            <option value="coolwarm">Coolwarm</option>
          </select>
        </div>
        <div
          style={{
            height: 8,
            borderRadius: 4,
            background: buildCssGradient(colorMap),
            marginBottom: 4,
          }}
        />
        <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: '#cbd5e1' }}>
          <span>{scalarMeta.format(scalarMeta.min)}</span>
          <span>{scalarMeta.format(midVal)}</span>
          <span>{scalarMeta.format(scalarMeta.max)}</span>
        </div>
      </div>

      {/* Clipping plane slider when active */}
      {clipAxis !== 'none' && (
        <div
          style={{
            position: 'absolute',
            right: 12,
            bottom: 52,
            zIndex: 10,
            background: 'rgba(15, 23, 42, 0.84)',
            color: '#e2e8f0',
            border: '1px solid rgba(148, 163, 184, 0.25)',
            borderRadius: 10,
            padding: '6px 10px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 11,
            backdropFilter: 'blur(8px)',
          }}
        >
          <span>{clipAxis.toUpperCase()} 剖切</span>
          <input
            type="range"
            min={0.05}
            max={0.98}
            step={0.01}
            value={clipRatio}
            onChange={(e) => setClipRatio(Number(e.target.value))}
            style={{ width: 96 }}
          />
          <span className="mono">{Math.round(clipRatio * 100)}%</span>
        </div>
      )}

      {/* Bottom-right 3D controls */}
      <div className="canvas-toolbar canvas-toolbar-3d">
        <button
          type="button"
          className={`btn btn-ghost btn-sm ${zScale > 1 ? 'active' : ''}`}
          style={{ fontFamily: 'var(--font-mono)', minWidth: 44 }}
          title="切换 Z 轴放大倍率（便于观察微通道高度方向流场）"
          onClick={() =>
            setZScale((s) => (s === 1 ? 3 : s === 3 ? 5 : s === 5 ? 10 : 1))
          }
        >
          <Layers className="icon icon-sm" />
          Z×{zScale}
        </button>
        <button
          type="button"
          className={`btn btn-ghost btn-sm ${showShell ? 'active' : ''}`}
          title="显示/隐藏半透明微通道外壳"
          onClick={() => setShowShell((v) => !v)}
        >
          <Eye className="icon icon-sm" />
          外壳
        </button>
        {fieldData.streamlines.length > 0 && simField !== 'streamlines' && (
          <button
            type="button"
            className={`btn btn-ghost btn-sm ${showStreamOverlay ? 'active' : ''}`}
            title="叠加显示 3D 流线"
            onClick={() => setShowStreamOverlay((v) => !v)}
          >
            <Sparkles className="icon icon-sm" />
            流线
          </button>
        )}
        {fieldData.streamlines.length > 0 && (simField === 'streamlines' || showStreamOverlay) && (
          <button
            type="button"
            className={`btn btn-ghost btn-icon btn-sm ${animateFlow ? 'active' : ''}`}
            title={animateFlow ? '暂停流动粒子动画' : '播放流动粒子动画'}
            onClick={() => setAnimateFlow((v) => !v)}
          >
            {animateFlow ? <Pause className="icon icon-sm" /> : <Play className="icon icon-sm" />}
          </button>
        )}
        <button
          type="button"
          className={`btn btn-ghost btn-sm ${clipAxis !== 'none' ? 'active' : ''}`}
          title="切换剖切面（关闭 → X 轴 → Y 轴）"
          onClick={() =>
            setClipAxis((a) => (a === 'none' ? 'x' : a === 'x' ? 'y' : 'none'))
          }
        >
          <Scissors className="icon icon-sm" />
          {clipAxis === 'none' ? '剖切' : `${clipAxis.toUpperCase()}切`}
        </button>
        <span className="sep" />
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          title="重置 3D 视角"
          onClick={handleResetView}
        >
          <RotateCcw className="icon icon-sm" />
        </button>
      </div>
    </div>
  );
};
