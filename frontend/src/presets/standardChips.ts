import { BlockElement, BlocksPattern, Design } from '../types';

export interface StandardChipTemplate {
  name: string;
  tag: string;
  desc: string;
  specs: string[];
  ready: boolean;
  design: Design;
}

function makeBlocksDesign(
  channel_height: number,
  elements: BlockElement[],
  pattern: BlocksPattern | null = null
): Design {
  return {
    chip_type: 'blocks',
    geometry: {
      unit: 'um',
      channel_height,
      continuous_channel_width: null,
      continuous_channel_length: null,
      outlet_width: null,
      outlet_length: null,
      dispersed_channel_width: null,
      dispersed_channel_length: null,
      inlet_port_diameter: null,
      dispersed_inlet_port_diameter: null,
      outlet_port_diameter: null,
      transition_angle_deg: null,
      branch_angle_deg: null,
      segments: null,
      elements,
      pattern,
    },
    simulation: null,
  };
}

// 1. 平行 4 直通道芯片
export const PARALLEL_CHANNELS_DESIGN: Design = makeBlocksDesign(
  100,
  [
    { kind: 'node', id: 'in', x: -5000, y: 0, is_port: true, port_diameter: 1000 },
    { kind: 'node', id: 'out', x: 5000, y: 0, is_port: true, port_diameter: 1000 },
    { kind: 'channel', from_id: 'in', to_id: 'out', width: 150, style: 'straight' },
  ],
  { count_x: 1, count_y: 4, pitch_x: 1000, pitch_y: 3000 }
);

// 2. 十字交叉芯片（CE / 聚焦）
export const CROSS_CHANNEL_DESIGN: Design = makeBlocksDesign(50, [
  { kind: 'node', id: 'center', x: 0, y: 0 },
  { kind: 'node', id: 'in_sample', x: -5000, y: 0, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'in_top', x: 0, y: 5000, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'in_bot', x: 0, y: -5000, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'outlet', x: 12000, y: 0, is_port: true, port_diameter: 1000 },
  { kind: 'channel', from_id: 'in_sample', to_id: 'center', width: 200, style: 'straight' },
  { kind: 'channel', from_id: 'in_top', to_id: 'center', width: 200, style: 'straight' },
  { kind: 'channel', from_id: 'in_bot', to_id: 'center', width: 200, style: 'straight' },
  { kind: 'channel', from_id: 'center', to_id: 'outlet', width: 200, style: 'straight' },
]);

// 3. H 型扩散萃取芯片（H-Filter）
export const H_FILTER_DESIGN: Design = makeBlocksDesign(50, [
  { kind: 'node', id: 'in_1', x: -4500, y: 2000, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'in_2', x: -4500, y: -2000, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'j_in', x: -2800, y: 0 },
  { kind: 'node', id: 'j_out', x: 2800, y: 0 },
  { kind: 'node', id: 'outlet_1', x: 4500, y: 2000, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'outlet_2', x: 4500, y: -2000, is_port: true, port_diameter: 1000 },
  { kind: 'channel', from_id: 'in_1', to_id: 'j_in', width: 200, style: 'straight' },
  { kind: 'channel', from_id: 'in_2', to_id: 'j_in', width: 200, style: 'straight' },
  { kind: 'channel', from_id: 'j_in', to_id: 'j_out', width: 400, style: 'straight' },
  { kind: 'channel', from_id: 'j_out', to_id: 'outlet_1', width: 200, style: 'straight' },
  { kind: 'channel', from_id: 'j_out', to_id: 'outlet_2', width: 200, style: 'straight' },
]);

// 4. 锯齿形微混合器（Zigzag Mixer）
export const ZIGZAG_MIXER_DESIGN: Design = makeBlocksDesign(50, [
  { kind: 'node', id: 'in_1', x: -1600, y: 800, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'in_2', x: -1600, y: -800, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'mix_in', x: 0, y: 0 },
  { kind: 'node', id: 'outlet', x: 6800, y: 0, is_port: true, port_diameter: 800 },
  { kind: 'channel', from_id: 'in_1', to_id: 'mix_in', width: 150, style: 'straight' },
  { kind: 'channel', from_id: 'in_2', to_id: 'mix_in', width: 150, style: 'straight' },
  {
    kind: 'channel',
    from_id: 'mix_in',
    to_id: 'outlet',
    width: 200,
    style: 'straight',
    waypoints: [
      { x: 750, y: 600 },
      { x: 1500, y: -600 },
      { x: 2250, y: 600 },
      { x: 3000, y: -600 },
      { x: 3750, y: 600 },
      { x: 4500, y: -600 },
      { x: 5250, y: 600 },
      { x: 5900, y: 0 },
    ],
  },
]);

// 5. 珍珠链扩张-收缩混合器（Pearl Chain Mixer）
export const PEARL_CHAIN_MIXER_DESIGN: Design = makeBlocksDesign(50, [
  { kind: 'node', id: 'in_1', x: -4000, y: 800, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'in_2', x: -4000, y: -800, is_port: true, port_diameter: 800 },
  {
    kind: 'linear_array',
    prefix: 'pearl',
    x: 1000,
    y: 0,
    template: { kind: 'well', diameter: 600, is_port: false },
    count_x: 6,
    count_y: 1,
    pitch_x: 1100,
    pitch_y: 1100,
    connect_x_width: 150,
  },
  { kind: 'node', id: 'outlet', x: 5500, y: 0, is_port: true, port_diameter: 800 },
  { kind: 'channel', from_id: 'in_1', to_id: 'pearl_0_0', width: 150, style: 'straight' },
  { kind: 'channel', from_id: 'in_2', to_id: 'pearl_0_0', width: 150, style: 'straight' },
  { kind: 'channel', from_id: 'pearl_5_0', to_id: 'outlet', width: 150, style: 'straight' },
]);

// 6. 旋流腔微混合器（Swirl Chamber Mixer）
export const SWIRL_MIXER_DESIGN: Design = makeBlocksDesign(80, [
  { kind: 'well', id: 'swirl_chamber', x: 0, y: 0, diameter: 2000, is_port: false },
  { kind: 'node', id: 'in_1', x: -3500, y: 850, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'in_2', x: -3500, y: -850, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'outlet', x: 3500, y: 0, is_port: true, port_diameter: 800 },
  {
    kind: 'channel',
    from_id: 'in_1',
    to_id: 'swirl_chamber',
    width: 200,
    style: 'straight',
    waypoints: [{ x: 0, y: 850 }],
  },
  {
    kind: 'channel',
    from_id: 'in_2',
    to_id: 'swirl_chamber',
    width: 200,
    style: 'straight',
    waypoints: [{ x: 0, y: -850 }],
  },
  { kind: 'channel', from_id: 'swirl_chamber', to_id: 'outlet', width: 250, style: 'straight' },
]);

// 7. 2D 流动聚焦液滴发生器（Flow-Focusing + 缩颈喷嘴）
export const FLOW_FOCUSING_DROPLET_DESIGN: Design = {
  chip_type: 'modular',
  geometry: {
    unit: 'um',
    channel_height: 50,
    continuous_channel_width: 100,
    continuous_channel_length: 1000,
    outlet_width: 200,
    outlet_length: 2000,
    dispersed_channel_width: null,
    dispersed_channel_length: null,
    inlet_port_diameter: 600,
    dispersed_inlet_port_diameter: null,
    outlet_port_diameter: 800,
    transition_angle_deg: null,
    branch_angle_deg: null,
    segments: [
      { kind: 'straight', length: 1000, width: 100 },
      {
        kind: 'side_inlet',
        side: 'both',
        width: 100,
        branch_length: 1000,
        branch_angle_deg: 90,
        top_port_diameter: 600,
        bottom_port_diameter: 600,
      },
      { kind: 'taper', length: 200, width_start: 100, width_end: 40 },
      { kind: 'straight', length: 150, width: 40 },
      { kind: 'taper', length: 300, width_start: 40, width_end: 200 },
      { kind: 'straight', length: 2000, width: 200 },
    ],
    elements: null,
    pattern: null,
  },
  simulation: null,
};

// 8. 菱形四联细胞培养腔芯片（Rhombic Chamber Array）
export const RHOMBIC_CHAMBER_ARRAY_DESIGN: Design = makeBlocksDesign(
  400,
  [
    { kind: 'node', id: 'in', x: -5000, y: 0, is_port: true, port_diameter: 1200 },
    { kind: 'node', id: 't_l', x: -3000, y: 0 },
    { kind: 'node', id: 'mid', x: 0, y: 0 },
    { kind: 'node', id: 't_r', x: 3000, y: 0 },
    { kind: 'node', id: 'out', x: 5000, y: 0, is_port: true, port_diameter: 1200 },
    { kind: 'channel', from_id: 'in', to_id: 't_l', width: 400, style: 'straight' },
    { kind: 'channel', from_id: 't_l', to_id: 'mid', width: 400, style: 'taper', width_start: 400, width_end: 2400 },
    { kind: 'channel', from_id: 'mid', to_id: 't_r', width: 400, style: 'taper', width_start: 2400, width_end: 400 },
    { kind: 'channel', from_id: 't_r', to_id: 'out', width: 400, style: 'straight' },
  ],
  { count_x: 1, count_y: 4, pitch_x: 1000, pitch_y: 4000 }
);

// 9. 96 孔板三联开放式器官芯片
export const WELL_96_TRIPLE_DESIGN: Design = makeBlocksDesign(200, [
  {
    kind: 'linear_array',
    prefix: 'well',
    x: 0,
    y: 0,
    template: { kind: 'well', diameter: 6000, is_port: true },
    count_x: 3,
    count_y: 1,
    pitch_x: 9000,
    pitch_y: 9000,
    connect_x_width: 500,
  },
]);

// 10. 分流-汇流（SAR）环形微混合器（闭环流道）
export const SAR_MIXER_DESIGN: Design = makeBlocksDesign(50, [
  { kind: 'node', id: 'in_1', x: -2600, y: 1000, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'in_2', x: -2600, y: -1000, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'j0', x: -1200, y: 0 },
  { kind: 'node', id: 'j1', x: 800, y: 0 },
  { kind: 'node', id: 'j2', x: 2800, y: 0 },
  { kind: 'node', id: 'j3', x: 4800, y: 0 },
  { kind: 'node', id: 'outlet', x: 6400, y: 0, is_port: true, port_diameter: 800 },
  { kind: 'channel', from_id: 'in_1', to_id: 'j0', width: 150, style: 'straight' },
  { kind: 'channel', from_id: 'in_2', to_id: 'j0', width: 150, style: 'straight' },
  { kind: 'channel', from_id: 'j0', to_id: 'j1', width: 150, style: 'straight', waypoints: [{ x: -200, y: 600 }] },
  { kind: 'channel', from_id: 'j0', to_id: 'j1', width: 150, style: 'straight', waypoints: [{ x: -200, y: -600 }] },
  { kind: 'channel', from_id: 'j1', to_id: 'j2', width: 150, style: 'straight', waypoints: [{ x: 1800, y: 600 }] },
  { kind: 'channel', from_id: 'j1', to_id: 'j2', width: 150, style: 'straight', waypoints: [{ x: 1800, y: -600 }] },
  { kind: 'channel', from_id: 'j2', to_id: 'j3', width: 150, style: 'straight', waypoints: [{ x: 3800, y: 600 }] },
  { kind: 'channel', from_id: 'j2', to_id: 'j3', width: 150, style: 'straight', waypoints: [{ x: 3800, y: -600 }] },
  { kind: 'channel', from_id: 'j3', to_id: 'outlet', width: 180, style: 'straight' },
]);

// 11. 圣诞树形浓度梯度发生器（Christmas-Tree MGG，多级闭环 + 蛇形混合 + 观察腔）
export const CHRISTMAS_TREE_GRADIENT_DESIGN: Design = makeBlocksDesign(80, [
  { kind: 'node', id: 'in_a', x: -5000, y: 1200, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'in_b', x: -5000, y: -1200, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'n1_0', x: -3800, y: 1200 },
  { kind: 'node', id: 'n1_1', x: -3800, y: -1200 },
  { kind: 'node', id: 'n2_0', x: -2800, y: 1800 },
  { kind: 'node', id: 'n2_1', x: -2800, y: 0 },
  { kind: 'node', id: 'n2_2', x: -2800, y: -1800 },
  { kind: 'node', id: 'm2_0', x: -1200, y: 1800 },
  { kind: 'node', id: 'm2_1', x: -1200, y: 0 },
  { kind: 'node', id: 'm2_2', x: -1200, y: -1800 },
  { kind: 'node', id: 'n3_0', x: -200, y: 2400 },
  { kind: 'node', id: 'n3_1', x: -200, y: 800 },
  { kind: 'node', id: 'n3_2', x: -200, y: -800 },
  { kind: 'node', id: 'n3_3', x: -200, y: -2400 },
  { kind: 'node', id: 'm3_0', x: 1600, y: 2400 },
  { kind: 'node', id: 'm3_1', x: 1600, y: 800 },
  { kind: 'node', id: 'm3_2', x: 1600, y: -800 },
  { kind: 'node', id: 'm3_3', x: 1600, y: -2400 },
  { kind: 'chamber', id: 'obs_chamber', x: 3600, y: 0, width: 5200, length: 3200, corner_radius: 200 },
  { kind: 'node', id: 'outlet', x: 7000, y: 0, is_port: true, port_diameter: 1000 },
  { kind: 'channel', from_id: 'in_a', to_id: 'n1_0', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'in_b', to_id: 'n1_1', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'n1_0', to_id: 'n2_0', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'n1_0', to_id: 'n2_1', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'n1_1', to_id: 'n2_1', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'n1_1', to_id: 'n2_2', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'n2_0', to_id: 'm2_0', width: 120, style: 'serpentine', cycles: 3, amplitude: 220, pitch: 360, corner_style: 'square' },
  { kind: 'channel', from_id: 'n2_1', to_id: 'm2_1', width: 120, style: 'serpentine', cycles: 3, amplitude: 220, pitch: 360, corner_style: 'square' },
  { kind: 'channel', from_id: 'n2_2', to_id: 'm2_2', width: 120, style: 'serpentine', cycles: 3, amplitude: 220, pitch: 360, corner_style: 'square' },
  { kind: 'channel', from_id: 'm2_0', to_id: 'n3_0', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'm2_0', to_id: 'n3_1', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'm2_1', to_id: 'n3_1', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'm2_1', to_id: 'n3_2', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'm2_2', to_id: 'n3_2', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'm2_2', to_id: 'n3_3', width: 120, style: 'straight' },
  { kind: 'channel', from_id: 'n3_0', to_id: 'm3_0', width: 120, style: 'serpentine', cycles: 3, amplitude: 220, pitch: 360, corner_style: 'square' },
  { kind: 'channel', from_id: 'n3_1', to_id: 'm3_1', width: 120, style: 'serpentine', cycles: 3, amplitude: 220, pitch: 360, corner_style: 'square' },
  { kind: 'channel', from_id: 'n3_2', to_id: 'm3_2', width: 120, style: 'serpentine', cycles: 3, amplitude: 220, pitch: 360, corner_style: 'square' },
  { kind: 'channel', from_id: 'n3_3', to_id: 'm3_3', width: 120, style: 'serpentine', cycles: 3, amplitude: 220, pitch: 360, corner_style: 'square' },
  { kind: 'channel', from_id: 'm3_0', to_id: 'obs_chamber', width: 120, style: 'straight', waypoints: [{ x: 2200, y: 2400 }] },
  { kind: 'channel', from_id: 'm3_1', to_id: 'obs_chamber', width: 120, style: 'straight', waypoints: [{ x: 2200, y: 800 }] },
  { kind: 'channel', from_id: 'm3_2', to_id: 'obs_chamber', width: 120, style: 'straight', waypoints: [{ x: 2200, y: -800 }] },
  { kind: 'channel', from_id: 'm3_3', to_id: 'obs_chamber', width: 120, style: 'straight', waypoints: [{ x: 2200, y: -2400 }] },
  { kind: 'channel', from_id: 'obs_chamber', to_id: 'outlet', width: 300, style: 'straight' },
]);

// 12. 三通道微柱阵列器官芯片（Three-Lane Hydrogel OoC）
export const THREE_LANE_OOC_DESIGN: Design = makeBlocksDesign(150, [
  { kind: 'chamber', id: 'ooc_core', x: 0, y: 0, width: 1800, length: 4000, corner_radius: 100 },
  {
    kind: 'pillar_array',
    id: 'pillar_top',
    x: 0,
    y: 300,
    shape: 'rect',
    pillar_width: 100,
    pillar_length: 200,
    count_x: 11,
    count_y: 1,
    pitch_x: 350,
    pitch_y: 350,
  },
  {
    kind: 'pillar_array',
    id: 'pillar_bot',
    x: 0,
    y: -300,
    shape: 'rect',
    pillar_width: 100,
    pillar_length: 200,
    count_x: 11,
    count_y: 1,
    pitch_x: 350,
    pitch_y: 350,
  },
  { kind: 'node', id: 't_l', x: -1800, y: 625 },
  { kind: 'node', id: 't_r', x: 1800, y: 625 },
  { kind: 'node', id: 'm_l', x: -1800, y: 0 },
  { kind: 'node', id: 'm_r', x: 1800, y: 0 },
  { kind: 'node', id: 'b_l', x: -1800, y: -625 },
  { kind: 'node', id: 'b_r', x: 1800, y: -625 },
  { kind: 'node', id: 'in_top', x: -4200, y: 1800, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'in_gel', x: -4200, y: 0, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'in_bot', x: -4200, y: -1800, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'outlet_top', x: 4200, y: 1800, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'outlet_gel', x: 4200, y: 0, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'outlet_bot', x: 4200, y: -1800, is_port: true, port_diameter: 1000 },
  { kind: 'channel', from_id: 'in_top', to_id: 't_l', width: 420, style: 'straight', waypoints: [{ x: -2800, y: 625 }] },
  { kind: 'channel', from_id: 't_r', to_id: 'outlet_top', width: 420, style: 'straight', waypoints: [{ x: 2800, y: 625 }] },
  { kind: 'channel', from_id: 'in_gel', to_id: 'm_l', width: 420, style: 'straight' },
  { kind: 'channel', from_id: 'm_r', to_id: 'outlet_gel', width: 420, style: 'straight' },
  { kind: 'channel', from_id: 'in_bot', to_id: 'b_l', width: 420, style: 'straight', waypoints: [{ x: -2800, y: -625 }] },
  { kind: 'channel', from_id: 'b_r', to_id: 'outlet_bot', width: 420, style: 'straight', waypoints: [{ x: 2800, y: -625 }] },
]);

// 13. DLD 确定性侧向位移分选芯片（偏移微柱阵列）
export const DLD_SORTING_DESIGN: Design = makeBlocksDesign(50, [
  { kind: 'chamber', id: 'dld_bed', x: 0, y: 0, width: 1200, length: 4200, corner_radius: 80 },
  {
    kind: 'pillar_array',
    id: 'dld_pillars',
    x: 0,
    y: 0,
    shape: 'circle',
    diameter: 60,
    count_x: 20,
    count_y: 7,
    pitch_x: 180,
    pitch_y: 150,
    col_shift_y: 15,
  },
  { kind: 'node', id: 'l_top', x: -2000, y: 300 },
  { kind: 'node', id: 'l_bot', x: -2000, y: -300 },
  { kind: 'node', id: 'r_top', x: 2000, y: 300 },
  { kind: 'node', id: 'r_bot', x: 2000, y: -300 },
  { kind: 'node', id: 'in_sample', x: -3600, y: 750, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'in_buffer', x: -3600, y: -750, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'outlet_large', x: 3600, y: 750, is_port: true, port_diameter: 800 },
  { kind: 'node', id: 'outlet_small', x: 3600, y: -750, is_port: true, port_diameter: 800 },
  { kind: 'channel', from_id: 'in_sample', to_id: 'l_top', width: 200, style: 'straight' },
  { kind: 'channel', from_id: 'in_buffer', to_id: 'l_bot', width: 200, style: 'straight' },
  { kind: 'channel', from_id: 'r_top', to_id: 'outlet_large', width: 200, style: 'straight' },
  { kind: 'channel', from_id: 'r_bot', to_id: 'outlet_small', width: 200, style: 'straight' },
]);

// 14. 多孔介质渗流芯片（EOR / 交错颗粒孔隙床）
export const POROUS_MEDIA_DESIGN: Design = makeBlocksDesign(50, [
  { kind: 'chamber', id: 'porous_bed', x: 0, y: 0, width: 2200, length: 4000, corner_radius: 100 },
  {
    kind: 'pillar_array',
    id: 'grains',
    x: 0,
    y: 0,
    shape: 'circle',
    diameter: 180,
    count_x: 11,
    count_y: 7,
    pitch_x: 300,
    pitch_y: 280,
    stagger_x: 150,
  },
  { kind: 'node', id: 'inlet', x: -4200, y: 0, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 't_in', x: -3200, y: 0 },
  { kind: 'node', id: 'b_l', x: -1950, y: 0 },
  { kind: 'node', id: 'b_r', x: 1950, y: 0 },
  { kind: 'node', id: 't_out', x: 3200, y: 0 },
  { kind: 'node', id: 'outlet', x: 4200, y: 0, is_port: true, port_diameter: 1000 },
  { kind: 'channel', from_id: 'inlet', to_id: 't_in', width: 300, style: 'straight' },
  { kind: 'channel', from_id: 't_in', to_id: 'b_l', width: 300, style: 'taper', width_start: 300, width_end: 2000 },
  { kind: 'channel', from_id: 'b_r', to_id: 't_out', width: 300, style: 'taper', width_start: 2000, width_end: 300 },
  { kind: 'channel', from_id: 't_out', to_id: 'outlet', width: 300, style: 'straight' },
]);

// 15. 阿基米德螺旋惯性分选芯片（Spiral Inertial Focusing）
export const SPIRAL_INERTIAL_SORTING_DESIGN: Design = makeBlocksDesign(80, [
  {
    kind: 'spiral',
    id: 'sp',
    x: 0,
    y: 0,
    width: 400,
    inner_radius: 2000,
    pitch: 900,
    turns: 3.5,
    start_angle_deg: 0,
    direction: 'ccw',
  },
  { kind: 'well', id: 'inlet', x: 0, y: 0, diameter: 1000, is_port: true },
  { kind: 'node', id: 'split', x: -5150, y: -3500 },
  { kind: 'node', id: 'outlet_inner', x: -3900, y: -6000, is_port: true, port_diameter: 1000 },
  { kind: 'node', id: 'outlet_outer', x: -6400, y: -6000, is_port: true, port_diameter: 1000 },
  { kind: 'channel', from_id: 'inlet', to_id: 'sp_in', width: 400, style: 'straight' },
  { kind: 'channel', from_id: 'sp_out', to_id: 'split', width: 400, style: 'straight' },
  { kind: 'channel', from_id: 'split', to_id: 'outlet_inner', width: 220, style: 'straight' },
  { kind: 'channel', from_id: 'split', to_id: 'outlet_outer', width: 220, style: 'straight' },
]);

export const STANDARD_CHIP_TEMPLATES: StandardChipTemplate[] = [
  {
    name: '2D 流动聚焦液滴芯片 (Flow-Focusing)',
    tag: '液滴生成',
    desc: '十字双侧鞘流夹断 + 40 μm 缩颈喷嘴与 200 μm 收集扩宽道，液滴均一性高',
    specs: ['40 μm 喷嘴', '双侧鞘流', 'H=50 μm'],
    ready: true,
    design: FLOW_FOCUSING_DROPLET_DESIGN,
  },
  {
    name: '圣诞树浓度梯度发生器 (Christmas-Tree MGG)',
    tag: '浓度梯度',
    desc: '双入口多级分流—蛇形混合闭环网络接入 5.2 mm 观察腔，形成连续浓度梯度',
    specs: ['3 级梯度网络', '蛇形混合', 'H=80 μm'],
    ready: true,
    design: CHRISTMAS_TREE_GRADIENT_DESIGN,
  },
  {
    name: '三通道微柱器官芯片 (3-Lane Hydrogel OoC)',
    tag: '器官芯片',
    desc: '中间水凝胶通道与两侧灌流道由双排矩形微柱分隔，适合血脑屏障与共培养',
    specs: ['22 根隔断微柱', '6 端口', 'H=150 μm'],
    ready: true,
    design: THREE_LANE_OOC_DESIGN,
  },
  {
    name: '阿基米德螺旋惯性分选芯片 (Spiral Sorting)',
    tag: '细胞分选',
    desc: '3.5 圈螺旋通道利用惯性升力与迪恩曳力连续分选不同粒径细胞，末端双出口分流',
    specs: ['3.5 圈螺旋', '宽 400 μm', 'H=80 μm'],
    ready: true,
    design: SPIRAL_INERTIAL_SORTING_DESIGN,
  },
  {
    name: 'DLD 确定性侧向位移芯片 (Micropillar DLD)',
    tag: '颗粒分选',
    desc: '20×7 列偏移 Ø60 μm 圆形微柱阵实现无标记连续粒径分选，双进双出布局',
    specs: ['140 根偏移微柱', '列偏 15 μm', 'H=50 μm'],
    ready: true,
    design: DLD_SORTING_DESIGN,
  },
  {
    name: '多孔介质渗流芯片 (EOR Porous Bed)',
    tag: '多孔介质',
    desc: '渐扩/渐缩匀流分配器 + 77 颗交错 Ø180 μm 介质柱阵列，用于渗流与驱替研究',
    specs: ['77 颗交错孔隙柱', '匀流渐变', 'H=50 μm'],
    ready: true,
    design: POROUS_MEDIA_DESIGN,
  },
  {
    name: '分流-汇流环形混合器 (SAR Mixer)',
    tag: '被动混合',
    desc: '3 级分流再汇合（Split-and-Recombine）闭环流道成倍增加扩散界面',
    specs: ['3 级 SAR 闭环', '宽 150 μm', 'H=50 μm'],
    ready: true,
    design: SAR_MIXER_DESIGN,
  },
  {
    name: '菱形四联细胞培养腔 (Rhombic Chamber)',
    tag: '细胞培养',
    desc: '渐扩/渐缩菱形过渡减少死角与气泡滞留，4 组并行阵列布局',
    specs: ['4 组并联', '腔宽 2400 μm', 'H=400 μm'],
    ready: true,
    design: RHOMBIC_CHAMBER_ARRAY_DESIGN,
  },
  {
    name: '96 孔板三联器官芯片 (96-Well Triple)',
    tag: '器官芯片',
    desc: '标准 9 mm 中心距三联开放培养孔 + 底部 500 μm 互联微通道，支持整组阵列复制',
    specs: ['Ø6000 μm', '9 mm 间距', 'H=200 μm'],
    ready: true,
    design: WELL_96_TRIPLE_DESIGN,
  },
  {
    name: 'H 型扩散萃取芯片 (H-Filter)',
    tag: '连续分离',
    desc: '双入口汇入 400 μm 主道并行层流、双出口分流，利用扩散速率差无膜分离分子',
    specs: ['2 进 2 出', '主道 400 μm', 'H=50 μm'],
    ready: true,
    design: H_FILTER_DESIGN,
  },
  {
    name: '十字交叉芯片 (Cross-Shaped)',
    tag: '电泳 / 聚焦',
    desc: '四向正交十字流道（宽 200 μm），适用于毛细管电泳进样分离与流体聚焦',
    specs: ['4 端口', '道宽 200 μm', 'H=50 μm'],
    ready: true,
    design: CROSS_CHANNEL_DESIGN,
  },
  {
    name: '平行 4 直通道芯片 (Parallel Channels)',
    tag: '高通量对照',
    desc: '单片 4 条互不连通直通道（150 μm × 10 mm），适用于多条件并行对比与剪切力实验',
    specs: ['4 独立通道', '宽 150 μm', 'H=100 μm'],
    ready: true,
    design: PARALLEL_CHANNELS_DESIGN,
  },
  {
    name: '锯齿形微混合器 (Zigzag Mixer)',
    tag: '被动混合',
    desc: '双入口汇合后连续尖锐折角诱发流线偏转，缩短层流混合距离',
    specs: ['8 折锯齿', '宽 200 μm', 'H=50 μm'],
    ready: true,
    design: ZIGZAG_MIXER_DESIGN,
  },
  {
    name: '珍珠链微混合器 (Pearl Chain)',
    tag: '被动混合',
    desc: '6 级 Ø600 μm 圆形腔室与 150 μm 窄道周期性扩张-收缩串联强化混合',
    specs: ['6 级串联腔', 'Ø600 / 150 μm', 'H=50 μm'],
    ready: true,
    design: PEARL_CHAIN_MIXER_DESIGN,
  },
  {
    name: '旋流腔微混合器 (Swirl Mixer)',
    tag: '被动混合',
    desc: '双入口切向注入 Ø2000 μm 圆形涡旋腔室产生旋流混合，适合中高雷诺数',
    specs: ['切向注入', 'Ø2000 μm 腔', 'H=80 μm'],
    ready: true,
    design: SWIRL_MIXER_DESIGN,
  },
];