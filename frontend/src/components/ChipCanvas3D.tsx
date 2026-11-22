import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  Layers,
  RotateCcw,
  Scan,
  Orbit,
  Eye,
} from 'lucide-react';
import { Design, PreviewData } from '../types';

export interface ChipCanvas3DProps {
  design: Design;
  previewData?: PreviewData | null;
  versionLabel: string;
  geometryId?: string | null;
  onSwitchTo2D?: () => void;
}

function createRoundedRectShape(width: number, height: number, radius: number): THREE.Shape {
  const s = new THREE.Shape();
  const hw = width / 2;
  const hh = height / 2;
  const r = Math.min(radius, hw * 0.4, hh * 0.4);
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + r);
  s.lineTo(hw, hh - r);
  s.quadraticCurveTo(hw, hh, hw - r, hh);
  s.lineTo(-hw + r, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - r);
  s.lineTo(-hw, -hh + r);
  s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return s;
}

export const ChipCanvas3D: React.FC<ChipCanvas3DProps> = ({
  design,
  previewData,
  versionLabel,
  geometryId,
  onSwitchTo2D,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const autoRotateRef = useRef<boolean>(false);

  const [zScale, setZScale] = useState<1 | 3 | 5>(3);
  const [showPdms, setShowPdms] = useState<boolean>(true);
  const [wireframe, setWireframe] = useState<boolean>(false);
  const [autoRotate, setAutoRotate] = useState<boolean>(false);

  useEffect(() => {
    autoRotateRef.current = autoRotate;
    if (controlsRef.current) {
      controlsRef.current.autoRotate = autoRotate;
    }
  }, [autoRotate]);

  const hUm = design.geometry.channel_height || 50;

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = Math.max(container.clientWidth, 300);
    const height = Math.max(container.clientHeight, 260);

    // Scene & Renderer
    const scene = new THREE.Scene();

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Studio glass environment for crisp refractions & specular highlights
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;

    // Camera & OrbitControls
    const camera = new THREE.PerspectiveCamera(38, width / height, 0.05, 100);
    camera.position.set(5.4, 4.4, 5.8);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.minDistance = 2.0;
    controls.maxDistance = 18.0;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.autoRotate = autoRotateRef.current;
    controls.autoRotateSpeed = 1.1;
    controlsRef.current = controls;

    // High-tech studio lights
    const ambient = new THREE.AmbientLight(0xcbe8ff, 0.45);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(6, 10, 6);
    scene.add(keyLight);

    const cyanRim = new THREE.DirectionalLight(0x38bdf8, 1.1);
    cyanRim.position.set(-7, 4, -5);
    scene.add(cyanRim);

    const accentPoint = new THREE.PointLight(0x06b6d4, 1.2, 18);
    accentPoint.position.set(0, 2.8, 0);
    scene.add(accentPoint);

    // Optical bench reference grid
    const grid = new THREE.GridHelper(14, 28, 0x1e3a5f, 0x0f2238);
    grid.position.y = -0.02;
    scene.add(grid);

    // Track disposable resources
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const pulseRings: THREE.Mesh[] = [];

    const pts = previewData?.outline;
    if (pts && pts.length >= 3) {
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const spanX = Math.max(maxX - minX, 100);
      const spanY = Math.max(maxY - minY, 100);
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;

      const worldTargetSpan = 6.2;
      const scale = worldTargetSpan / Math.max(spanX, spanY);
      const normW = spanX * scale;
      const normD = spanY * scale;

      const chHeight = Math.max(0.05, hUm * scale * zScale);
      const glassBaseH = 0.14;
      const pdmsTopH = Math.max(0.45, chHeight * 1.9 + 0.25);

      const chipGroup = new THREE.Group();
      scene.add(chipGroup);

      // 1. Extruded Microchannel Fluid Body
      const channelShape = new THREE.Shape();
      pts.forEach(([x, y], idx) => {
        const sx = (x - cx) * scale;
        const sy = (y - cy) * scale;
        if (idx === 0) channelShape.moveTo(sx, sy);
        else channelShape.lineTo(sx, sy);
      });
      channelShape.closePath();

      const chGeom = new THREE.ExtrudeGeometry(channelShape, {
        depth: chHeight,
        bevelEnabled: true,
        bevelThickness: Math.min(0.012, chHeight * 0.08),
        bevelSize: Math.min(0.012, chHeight * 0.08),
        bevelSegments: 2,
      });
      // Rotate so 2D (X, Y) lies on XZ plane and extrusion goes +Y
      chGeom.rotateX(-Math.PI / 2);
      geometries.push(chGeom);

      const chMat = new THREE.MeshPhysicalMaterial({
        color: 0x0ea5e9,
        emissive: 0x0284c7,
        emissiveIntensity: 0.42,
        roughness: 0.12,
        metalness: 0.05,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
        transparent: true,
        opacity: wireframe ? 0.3 : 0.9,
        wireframe,
      });
      materials.push(chMat);

      const chMesh = new THREE.Mesh(chGeom, chMat);
      chMesh.position.y = glassBaseH;
      chipGroup.add(chMesh);

      // Crisp luminous edges on microchannel
      const chEdgesGeom = new THREE.EdgesGeometry(chGeom, 18);
      geometries.push(chEdgesGeom);
      const chEdgesMat = new THREE.LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.78,
      });
      materials.push(chEdgesMat);
      const chEdges = new THREE.LineSegments(chEdgesGeom, chEdgesMat);
      chEdges.position.y = glassBaseH;
      chipGroup.add(chEdges);

      // 2. Transparent Glass Slide + PDMS Chip Block
      if (showPdms) {
        const padX = Math.max(0.75, normW * 0.14);
        const padD = Math.max(0.75, normD * 0.18);
        const slabW = normW + padX * 2;
        const slabD = normD + padD * 2;
        const slabShape = createRoundedRectShape(slabW, slabD, 0.24);

        // Optical borosilicate glass base slide
        const baseGeom = new THREE.ExtrudeGeometry(slabShape, {
          depth: glassBaseH,
          bevelEnabled: true,
          bevelThickness: 0.015,
          bevelSize: 0.015,
          bevelSegments: 2,
        });
        baseGeom.rotateX(-Math.PI / 2);
        geometries.push(baseGeom);

        const baseMat = new THREE.MeshPhysicalMaterial({
          color: 0x94a3b8,
          roughness: 0.08,
          metalness: 0.1,
          transmission: 0.55,
          thickness: 0.4,
          ior: 1.52,
          clearcoat: 1.0,
          transparent: true,
          opacity: wireframe ? 0.25 : 0.42,
          wireframe,
          depthWrite: false,
        });
        materials.push(baseMat);

        const baseMesh = new THREE.Mesh(baseGeom, baseMat);
        baseMesh.position.y = 0;
        chipGroup.add(baseMesh);

        // Transparent PDMS top block (IOR = 1.43)
        const pdmsGeom = new THREE.ExtrudeGeometry(slabShape, {
          depth: pdmsTopH,
          bevelEnabled: true,
          bevelThickness: 0.03,
          bevelSize: 0.03,
          bevelSegments: 3,
        });
        pdmsGeom.rotateX(-Math.PI / 2);
        geometries.push(pdmsGeom);

        const pdmsMat = new THREE.MeshPhysicalMaterial({
          color: 0xe0f2fe,
          roughness: 0.06,
          metalness: 0.0,
          transmission: 0.84,
          thickness: 1.2,
          ior: 1.43,
          clearcoat: 1.0,
          clearcoatRoughness: 0.05,
          transparent: true,
          opacity: wireframe ? 0.22 : 0.34,
          wireframe,
          depthWrite: false,
        });
        materials.push(pdmsMat);

        const pdmsMesh = new THREE.Mesh(pdmsGeom, pdmsMat);
        pdmsMesh.position.y = glassBaseH;
        chipGroup.add(pdmsMesh);

        // Crystal rim outline on PDMS block
        const pdmsEdgeGeom = new THREE.EdgesGeometry(pdmsGeom, 25);
        geometries.push(pdmsEdgeGeom);
        const pdmsEdgeMat = new THREE.LineBasicMaterial({
          color: 0xbae6fd,
          transparent: true,
          opacity: 0.36,
        });
        materials.push(pdmsEdgeMat);
        const pdmsEdges = new THREE.LineSegments(pdmsEdgeGeom, pdmsEdgeMat);
        pdmsEdges.position.y = glassBaseH;
        chipGroup.add(pdmsEdges);
      }

      // 3. Port Punch Reservoirs & Glowing Collar Rings (1:1 synced with physical port diameters)
      const defaultPortRadius = Math.max(0.11, Math.min(0.24, Math.sqrt(normW * normD) * 0.038));
      const portHeight = showPdms ? pdmsTopH + 0.04 : chHeight + 0.16;

      for (const port of previewData.ports) {
        const hasRealReservoir = Boolean(
          port.port_diameter_um && port.port_diameter_um > 0 && port.reservoir_center_um
        );
        const anchor = hasRealReservoir ? port.reservoir_center_um! : port.center_um;
        const px = (anchor[0] - cx) * scale;
        const pz = -(anchor[1] - cy) * scale;

        const portRadius = hasRealReservoir
          ? (port.port_diameter_um! / 2) * scale
          : defaultPortRadius;
        const colRadius = hasRealReservoir ? portRadius : portRadius * 0.78;
        const sleeveRadius = hasRealReservoir ? portRadius + 0.015 : portRadius;

        const colStartY = hasRealReservoir ? glassBaseH + chHeight : glassBaseH;
        const colHeight = Math.max(0.04, glassBaseH + portHeight - colStartY);
        const isOutlet = port.name === 'outlet' || port.name.startsWith('outlet_');
        const portColor = isOutlet ? 0xfb923c : 0x38bdf8;
        const portEmissive = isOutlet ? 0xea580c : 0x0284c7;

        // Vertical fluid reservoir column
        const colGeom = new THREE.CylinderGeometry(colRadius, colRadius, colHeight, 48);
        geometries.push(colGeom);
        const colMat = new THREE.MeshPhysicalMaterial({
          color: portColor,
          emissive: portEmissive,
          emissiveIntensity: 0.35,
          roughness: 0.15,
          clearcoat: 1.0,
          transparent: true,
          opacity: wireframe ? 0.3 : 0.78,
          wireframe,
        });
        materials.push(colMat);
        const colMesh = new THREE.Mesh(colGeom, colMat);
        colMesh.position.set(px, colStartY + colHeight / 2, pz);
        chipGroup.add(colMesh);

        // Outer glass punch bore sleeve
        if (showPdms && !wireframe) {
          const sleeveGeom = new THREE.CylinderGeometry(
            sleeveRadius,
            sleeveRadius,
            portHeight,
            48,
            1,
            true
          );
          geometries.push(sleeveGeom);
          const sleeveMat = new THREE.MeshPhysicalMaterial({
            color: 0xe0f2fe,
            roughness: 0.08,
            transparent: true,
            opacity: 0.28,
            side: THREE.DoubleSide,
            depthWrite: false,
          });
          materials.push(sleeveMat);
          const sleeve = new THREE.Mesh(sleeveGeom, sleeveMat);
          sleeve.position.set(px, glassBaseH + portHeight / 2, pz);
          chipGroup.add(sleeve);
        }

        // Top luminous halo ring (clamped thickness so large ports stay crisp)
        const ringThickness = Math.max(0.035, Math.min(0.085, portRadius * 0.22));
        const ringInner = Math.max(0.02, colRadius - ringThickness * 0.25);
        const ringOuter = colRadius + ringThickness * 0.75;
        const ringGeom = new THREE.RingGeometry(ringInner, ringOuter, 48);
        ringGeom.rotateX(-Math.PI / 2);
        geometries.push(ringGeom);
        const ringMat = new THREE.MeshBasicMaterial({
          color: portColor,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
        });
        materials.push(ringMat);
        const ring = new THREE.Mesh(ringGeom, ringMat);
        ring.position.set(px, glassBaseH + portHeight + 0.015, pz);
        chipGroup.add(ring);
        pulseRings.push(ring);
      }

      controls.target.set(0, glassBaseH + chHeight * 0.5, 0);
      controls.update();
    }

    // Animation loop
    let rafId = 0;
    const clock = new THREE.Clock();
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      for (let i = 0; i < pulseRings.length; i++) {
        const ring = pulseRings[i];
        const s = 1 + 0.05 * Math.sin(t * 2.4 + i * 1.2);
        ring.scale.set(s, 1, s);
      }
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    // Responsive ResizeObserver
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(entry.contentRect.width, 200);
        const h = Math.max(entry.contentRect.height, 200);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    ro.observe(container);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      envTex.dispose();
      pmrem.dispose();
      renderer.dispose();
    };
  }, [previewData, hUm, zScale, showPdms, wireframe]);

  const setIsoView = () => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    cam.position.set(5.4, 4.4, 5.8);
    ctrl.update();
  };

  const setTopView = () => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    cam.position.set(0, 8.6, 0.01);
    ctrl.update();
  };

  const cycleZScale = () => {
    setZScale((prev) => (prev === 1 ? 3 : prev === 3 ? 5 : 1));
  };

  return (
    <div className="canvas canvas-3d">
      <div className="canvas-info">
        <span className="badge mono badge-3d">
          {versionLabel}
          {geometryId ? ` · ${geometryId.slice(0, 8)}` : ''}
        </span>
        <span className="badge mono badge-3d">
          H = {hUm} μm{zScale > 1 ? ` (Z ×${zScale})` : ' (1:1)'}
        </span>
        <span className="badge mono badge-3d">{design.chip_type}</span>
      </div>

      {onSwitchTo2D && (
        <div className="canvas-mode-switch dark">
          <button type="button" onClick={onSwitchTo2D}>
            2D
          </button>
          <button type="button" className="active">
            3D
          </button>
        </div>
      )}

      <div className="canvas-3d-legend">
        <span><i style={{ background: '#38bdf8' }} /> 入口</span>
        <span><i style={{ background: '#fb923c' }} /> 出口</span>
        <span><i style={{ background: 'rgba(224,242,254,0.6)', border: '1px solid #bae6fd' }} /> PDMS</span>
      </div>

      <div ref={mountRef} className="canvas-3d-mount" />

      <div className="canvas-toolbar canvas-toolbar-3d">
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          title="复位等轴测视角"
          onClick={setIsoView}
        >
          <RotateCcw className="icon icon-sm" />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          title="俯视图"
          onClick={setTopView}
        >
          <Eye className="icon icon-sm" />
        </button>
        <span className="sep"></span>
        <button
          type="button"
          className={`btn btn-ghost btn-sm ${zScale > 1 ? 'active' : ''}`}
          title="切换 Z 轴高度放大倍率（便于观察微米级流道）"
          onClick={cycleZScale}
          style={{ fontFamily: 'var(--font-mono)', minWidth: 44 }}
        >
          Z ×{zScale}
        </button>
        <span className="sep"></span>
        <button
          type="button"
          className={`btn btn-ghost btn-icon btn-sm ${showPdms ? 'active' : ''}`}
          title={showPdms ? '隐藏透明 PDMS 基底' : '显示透明 PDMS 基底'}
          onClick={() => setShowPdms((v) => !v)}
        >
          <Layers className="icon icon-sm" />
        </button>
        <button
          type="button"
          className={`btn btn-ghost btn-icon btn-sm ${wireframe ? 'active' : ''}`}
          title={wireframe ? '切换实体透视' : '切换线框模式'}
          onClick={() => setWireframe((v) => !v)}
        >
          <Scan className="icon icon-sm" />
        </button>
        <button
          type="button"
          className={`btn btn-ghost btn-icon btn-sm ${autoRotate ? 'active' : ''}`}
          title={autoRotate ? '停止自动旋转' : '开启自动缓速旋转'}
          onClick={() => setAutoRotate((v) => !v)}
        >
          <Orbit className="icon icon-sm" />
        </button>
      </div>
    </div>
  );
};

export default ChipCanvas3D;