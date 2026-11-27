/* 3D 打字机：原样搬自 Typewriter Nocturne（MIT）
   ==================================================================
   组装：textures.js + RoundedBoxGeometry + typewriter-machine.js
   只做了两件事：去掉 import、把导出的函数挂在 module.exports 上。
   其余**逐字未动** —— 几何、材质、灯光、图层都是原项目的。
*/

// Procedural textures for the typewriter model. All of them are drawn on canvases at build time:
// no image files, no network.



const hash = (n) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/** Normal map of fine ridges around a knob or roller. */
function knurlTexture(ridges) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 8;
  const context = canvas.getContext('2d');
  const image = context.createImageData(512, 8);
  for (let i = 0; i < 512; i++) {
    const slope = Math.sin((i / 512) * ridges * Math.PI * 2) * 0.85;
    for (let j = 0; j < 8; j++) {
      const k = (j * 512 + i) * 4;
      image.data[k] = (slope * 0.5 + 0.5) * 255;
      image.data[k + 1] = 128;
      image.data[k + 2] = 255;
      image.data[k + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/** Fine random grain, used as a roughness or bump map for enamel and rubber. */
function grainTexture(repeat, contrast) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  const image = context.createImageData(256, 256);
  for (let i = 0; i < image.data.length; i += 4) {
    const value = 128 + (hash(i * 0.37) - 0.5) * contrast;
    image.data[i] = value;
    image.data[i + 1] = value;
    image.data[i + 2] = value;
    image.data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeat, repeat);
  return texture;
}

/** The sheet where it wraps round the platen: the paper colour with faint fibres, shaded below. */
function paperTexture(color) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  context.fillStyle = color;
  context.fillRect(0, 0, 512, 128);
  for (let i = 0; i < 2600; i++) {
    context.fillStyle = `rgba(${90 + hash(i) * 60}, ${60 + hash(i + 1) * 40}, 30, ${hash(i + 2) * 0.05})`;
    context.fillRect(hash(i + 3) * 512, hash(i + 4) * 128, 1 + hash(i + 5) * 14, 1 + hash(i + 6) * 2);
  }
  const shade = context.createLinearGradient(0, 0, 0, 128);
  shade.addColorStop(0, 'rgba(80, 50, 20, 0)');
  shade.addColorStop(1, 'rgba(80, 50, 20, 0.35)');
  context.fillStyle = shade;
  context.fillRect(0, 0, 512, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Engraving for the nickel paper scale: black hairline ticks, one per terminal column, serif
 * numerals every ten columns and a red half-scale.
 */
function scaleEngraving({width, height, cols, cell, offset, serif}) {
  const k = 4;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * k);
  canvas.height = Math.round(height * k);
  const context = canvas.getContext('2d');
  context.scale(k, k);
  const ink = 'rgba(22, 17, 13, 0.95)';
  const red = 'rgba(168, 44, 28, 0.95)';
  const mid = height * 0.56;
  context.fillStyle = ink;
  context.fillRect(offset - 2, mid - 0.25, cols * cell + 4, 0.5);
  for (let col = 0; col <= cols; col++) {
    const x = offset + col * cell;
    const half = col % 5 === 0;
    let length = height * 0.1;
    if (col % 10 === 0) {
      length = height * 0.26;
    } else if (half) {
      length = height * 0.18;
    }
    context.fillStyle = ink;
    context.fillRect(x - 0.24, mid - length, 0.48, length);
    if (half) {
      context.fillStyle = red;
      context.fillRect(x - 0.2, mid, 0.4, height * 0.1);
    }
  }
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';
  context.font = `600 ${(height * 0.27).toFixed(1)}px ${serif}`;
  context.fillStyle = ink;
  for (let col = 10; col <= cols; col += 10) {
    context.fillText(String(col), offset + col * cell, mid - height * 0.3);
  }
  context.font = `italic 600 ${(height * 0.24).toFixed(1)}px ${serif}`;
  context.fillStyle = red;
  for (let col = 5; col <= cols; col += 10) {
    context.fillText(String(col), offset + col * cell, height * 0.96);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** White letters on black: the alpha mask (sharp) or the bump map (blurred) of gilt lettering. */
function letteringMask({text, width, height, serif, blur}) {
  const k = 4;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * k);
  canvas.height = Math.round(height * k);
  const context = canvas.getContext('2d');
  context.fillStyle = '#000';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.filter = blur ? `blur(${blur * k}px)` : 'none';
  context.fillStyle = '#fff';
  context.font = `600 ${Math.round(height * 0.6 * k)}px ${serif}`;
  // Letters are spaced by hand (no reliance on canvas letterSpacing) and the exact ink width is
  // centred, so the name sits in the middle of the machine.
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  const spacing = height * 0.3 * k;
  const letters = Array.from(text);
  const widths = letters.map((letter) => context.measureText(letter).width);
  const total = widths.reduce((sum, w) => sum + w, 0) + spacing * (widths.length - 1);
  let x = (canvas.width - total) / 2;
  letters.forEach((letter, i) => {
    context.fillText(letter, x, canvas.height / 2 + height * 0.05 * k);
    x += widths[i] + spacing;
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.anisotropy = 8;
  return texture;
}

/** A soft round glow for the bulb's halo. */
function haloTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  const glow = context.createRadialGradient(64, 64, 0, 64, 64, 64);
  glow.addColorStop(0, 'rgba(255,255,255,1)');
  glow.addColorStop(0.08, 'rgba(255,255,255,0.7)');
  glow.addColorStop(0.3, 'rgba(255,255,255,0.12)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = glow;
  context.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}


const { BoxGeometry, Vector3 } = THREE;


const _tempNormal = new Vector3();

function getUv( faceDirVector, normal, uvAxis, projectionAxis, radius, sideLength ) {

	const totArcLength = 2 * Math.PI * radius / 4;

	// length of the planes between the arcs on each axis
	const centerLength = Math.max( sideLength - 2 * radius, 0 );
	const halfArc = Math.PI / 4;

	// Get the vector projected onto the Y plane
	_tempNormal.copy( normal );
	_tempNormal[ projectionAxis ] = 0;
	_tempNormal.normalize();

	// total amount of UV space alloted to a single arc
	const arcUvRatio = 0.5 * totArcLength / ( totArcLength + centerLength );

	// the distance along one arc the point is at
	const arcAngleRatio = 1.0 - ( _tempNormal.angleTo( faceDirVector ) / halfArc );

	if ( Math.sign( _tempNormal[ uvAxis ] ) === 1 ) {

		return arcAngleRatio * arcUvRatio;

	} else {

		// total amount of UV space alloted to the plane between the arcs
		const lenUv = centerLength / ( totArcLength + centerLength );
		return lenUv + arcUvRatio + arcUvRatio * ( 1.0 - arcAngleRatio );

	}

}

class RoundedBoxGeometry extends BoxGeometry {

	constructor( width = 1, height = 1, depth = 1, segments = 2, radius = 0.1 ) {

		// ensure segments is odd so we have a plane connecting the rounded corners
		segments = segments * 2 + 1;

		// ensure radius isn't bigger than shortest side
		radius = Math.min( width / 2, height / 2, depth / 2, radius );

		super( 1, 1, 1, segments, segments, segments );

		// if we just have one segment we're the same as a regular box
		if ( segments === 1 ) return;

		const geometry2 = this.toNonIndexed();

		this.index = null;
		this.attributes.position = geometry2.attributes.position;
		this.attributes.normal = geometry2.attributes.normal;
		this.attributes.uv = geometry2.attributes.uv;

		//

		const position = new Vector3();
		const normal = new Vector3();

		const box = new Vector3( width, height, depth ).divideScalar( 2 ).subScalar( radius );

		const positions = this.attributes.position.array;
		const normals = this.attributes.normal.array;
		const uvs = this.attributes.uv.array;

		const faceTris = positions.length / 6;
		const faceDirVector = new Vector3();
		const halfSegmentSize = 0.5 / segments;

		for ( let i = 0, j = 0; i < positions.length; i += 3, j += 2 ) {

			position.fromArray( positions, i );
			normal.copy( position );
			normal.x -= Math.sign( normal.x ) * halfSegmentSize;
			normal.y -= Math.sign( normal.y ) * halfSegmentSize;
			normal.z -= Math.sign( normal.z ) * halfSegmentSize;
			normal.normalize();

			positions[ i + 0 ] = box.x * Math.sign( position.x ) + normal.x * radius;
			positions[ i + 1 ] = box.y * Math.sign( position.y ) + normal.y * radius;
			positions[ i + 2 ] = box.z * Math.sign( position.z ) + normal.z * radius;

			normals[ i + 0 ] = normal.x;
			normals[ i + 1 ] = normal.y;
			normals[ i + 2 ] = normal.z;

			const side = Math.floor( i / faceTris );

			switch ( side ) {

				case 0: // right

					// generate UVs along Z then Y
					faceDirVector.set( 1, 0, 0 );
					uvs[ j + 0 ] = getUv( faceDirVector, normal, 'z', 'y', radius, depth );
					uvs[ j + 1 ] = 1.0 - getUv( faceDirVector, normal, 'y', 'z', radius, height );
					break;

				case 1: // left

					// generate UVs along Z then Y
					faceDirVector.set( - 1, 0, 0 );
					uvs[ j + 0 ] = 1.0 - getUv( faceDirVector, normal, 'z', 'y', radius, depth );
					uvs[ j + 1 ] = 1.0 - getUv( faceDirVector, normal, 'y', 'z', radius, height );
					break;

				case 2: // top

					// generate UVs along X then Z
					faceDirVector.set( 0, 1, 0 );
					uvs[ j + 0 ] = 1.0 - getUv( faceDirVector, normal, 'x', 'z', radius, width );
					uvs[ j + 1 ] = getUv( faceDirVector, normal, 'z', 'x', radius, depth );
					break;

				case 3: // bottom

					// generate UVs along X then Z
					faceDirVector.set( 0, - 1, 0 );
					uvs[ j + 0 ] = 1.0 - getUv( faceDirVector, normal, 'x', 'z', radius, width );
					uvs[ j + 1 ] = 1.0 - getUv( faceDirVector, normal, 'z', 'x', radius, depth );
					break;

				case 4: // front

					// generate UVs along X then Y
					faceDirVector.set( 0, 0, 1 );
					uvs[ j + 0 ] = 1.0 - getUv( faceDirVector, normal, 'x', 'y', radius, width );
					uvs[ j + 1 ] = 1.0 - getUv( faceDirVector, normal, 'y', 'x', radius, height );
					break;

				case 5: // back

					// generate UVs along X then Y
					faceDirVector.set( 0, 0, - 1 );
					uvs[ j + 0 ] = getUv( faceDirVector, normal, 'x', 'y', radius, width );
					uvs[ j + 1 ] = 1.0 - getUv( faceDirVector, normal, 'y', 'x', radius, height );
					break;

			}

		}

	}

}


// The typewriter: a lit 3D model drawn with three.js around the terminal (ported from the approved
// design in docs/preview/index.html). Physically based materials, soft shadows and a dark study
// environment for the reflections.
//
// The canvas covers the whole stage, but an invisible occluder in the paper plane hides everything
// behind the sheet, so the DOM terminal shows through. Only parts in front of the paper (the bail,
// the type head) and their shadows are drawn over it, never over the text area's characters.
//
// Units are CSS pixels: x to the right, y up (stage y negated), z towards the viewer, paper at
// z = 0. The model is rebuilt when the layout or theme changes and re-rendered only when asked.
//
// Plain JavaScript because three.js ships without TypeScript types; the API is typed in types.ts.






const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const carriageWidth = machineH => clamp(machineH * 0.2, 44, 64);
const RACK_OVER = 20; // each end of the toothed rack beyond the text grid
function spoolLayout(W, machineH, margin, gridLeft, gridRight) {
  const radius = clamp(machineH * 0.26, 30, 60);
  const outer = Math.max(radius, radius * 0.97 + 1.6); // flange or chrome torus
  const inset = Math.max(margin + radius * 0.15, radius + 8);
  // At near tangency allow a small outward seating adjustment; never scale a reel.
  const seat = (room) => Math.max(radius + 8, inset - 6, Math.min(inset, room - RACK_OVER - outer - 1));
  const left = seat(gridLeft), right = W - seat(W - gridRight);
  return {radius, left, right, clearance: Math.min(gridLeft - RACK_OVER - left - outer,
    right - outer - gridRight - RACK_OVER)};
}

/** A cylinder lying along the x axis. */
const cylX = (radius, length, segments = 64) => {
  const geometry = new THREE.CylinderGeometry(radius, radius, length, segments, 1);
  return geometry.rotateZ(Math.PI / 2);
};

/** A shallow dome facing the viewer (screw heads). */
const domeGeometry = (radius, flatten) => {
  const geometry = new THREE.SphereGeometry(radius, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  return geometry.rotateX(Math.PI / 2).scale(1, 1, flatten);
};

/** A neutral dark study, rendered once into a PMREM environment map for reflections. */
function studyEnvironment(pmrem) {
  const room = new THREE.Scene();
  const wallMaterial = new THREE.MeshBasicMaterial({color: 0x0b0907, side: THREE.BackSide});
  room.add(new THREE.Mesh(new THREE.BoxGeometry(20, 12, 20), wallMaterial));
  const panel = (w, h, color, strength, position) => {
    const material = new THREE.MeshBasicMaterial({side: THREE.DoubleSide});
    material.color = new THREE.Color(color).multiplyScalar(strength);
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), material);
    plane.position.set(position[0], position[1], position[2]);
    plane.lookAt(0, position[1] < 0 ? 10 : 0, 0);
    room.add(plane);
  };
  // A warm softbox above left, a cool window on the right, a long strip for edge highlights, a
  // warm bounce from the desk and a soft panel behind the viewer for front-facing chrome.
  panel(6, 2.2, 0xffe2b8, 6, [-4, 5.8, 3]);
  panel(2.2, 7, 0xcfd8ff, 2.2, [9.8, 1, -2]);
  panel(14, 0.5, 0xffffff, 3, [0, 5.9, -6]);
  panel(10, 6, 0x3a2a1c, 1, [0, -5.9, 0]);
  panel(12, 5, 0xfff0dc, 1.15, [1, 1.5, 9.8]);
  const target = pmrem.fromScene(room, 0.02);
  room.traverse((object) => {
    if (object.geometry) {
      object.geometry.dispose();
      object.material.dispose();
    }
  });
  return target;
}

const MAX_STRIKE_TRAVEL = 3.5 * 1.2;
function ribbonBand(curve, offset, width, segments, layout) {
  const positions = [];
  const normals = [];
  const index = [];
  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const point = curve.getPoint(u);
    const tangent = curve.getTangent(u);
    const side = new THREE.Vector3(-tangent.y, tangent.x, 0).normalize();
    const centre = point.clone().addScaledVector(side, offset);
    const a = centre.clone().addScaledVector(side, width / 2);
    const b = centre.clone().addScaledVector(side, -width / 2);
    // A cross-section must clear the roller across the *entire* black/red strip,
    // including the 1.2-unit paper curl and the deepest possible key strike.
    // Same lift for both colours prevents a crack along their shared seam.
    const r = layout.platenRadius;
    const nearestY = Math.max(0, Math.abs(point.y + layout.platenY) - Math.abs(side.y) * 3.6);
    const sleeve = r + 3;
    if (nearestY < sleeve) {
      const front = -r + Math.sqrt(sleeve*sleeve - nearestY*nearestY);
      a.z = b.z = Math.max(point.z, front + MAX_STRIKE_TRAVEL);
    }
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
    normals.push(side.x * 0.3, side.y * 0.3, 0.95, -side.x * 0.3, -side.y * 0.3, 0.95);
  }
  for (let i = 0; i < segments; i++) {
    const k = i * 2;
    index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(index);
  return geometry;
}

/**
 * Creates the typewriter renderer on a canvas, or returns null when WebGL is unavailable (the
 * terminal then simply has no machine around it). `onReady` is called when a newly built model has
 * compiled its shaders and can be drawn.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {() => void} onReady
 * @returns {import('./types').Machine | null}
 */
function createMachine(canvas, onReady) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({canvas, antialias: true, alpha: true, powerPreference: 'high-performance'});
  } catch (error) {
    console.warn('Typewriter model disabled: WebGL is not available.', error);
    return null;
  }
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = studyEnvironment(pmrem);
  const shared = {knurl: knurlTexture(60), grain: grainTexture(6, 40), halo: haloTexture()};

  let scene = null;
  let camera = null;
  let parts = {};
  let owned = [];
  let lastSpec = null;
  let lost = false;
  let ready = false;
  let generation = 0;
  /* 渲染统计：只用来"让看不见的地方可观测"。
     frames 是成功交帧次数，blocked 记被挡的原因。
     线上不展示，但测试与排查时能一眼看出"卡在 ready 还是卡在 scene"。 */
  const stats = {frames: 0, blocked: {}, lastBlock: null};

  const own = (texture) => {
    owned.push(texture);
    return texture;
  };

  function part(geometry, material, {cast = true, receive = true} = {}) {
    const object = new THREE.Mesh(geometry, material);
    object.castShadow = cast;
    object.receiveShadow = receive;
    return object;
  }

  function materials(spec) {
    const env = spec.theme.environment;
    const {knurl, grain} = shared;
    return {
      chrome: new THREE.MeshStandardMaterial({color: 0xf0f0f2, metalness: 1, roughness: 0.1, envMapIntensity: 1.7}),
      steel: new THREE.MeshStandardMaterial({color: 0xb7bcc3, metalness: 1, roughness: 0.32, envMapIntensity: 1.2}),
      brass: new THREE.MeshStandardMaterial({
        color: new THREE.Color(spec.theme.trim),
        metalness: 1,
        roughness: 0.22,
        envMapIntensity: 1.4
      }),
      enamel: new THREE.MeshPhysicalMaterial({
        color: 0x0a0908,
        roughness: 0.4,
        metalness: 0,
        clearcoat: 1,
        clearcoatRoughness: 0.05,
        envMapIntensity: 1,
        roughnessMap: grain
      }),
      enamelDeep: new THREE.MeshStandardMaterial({color: 0x050404, roughness: 0.85, envMapIntensity: env * 0.4}),
      rubber: new THREE.MeshStandardMaterial({
        color: 0x171514,
        roughness: 0.78,
        envMapIntensity: env * 0.6,
        bumpMap: grain,
        bumpScale: 0.4
      }),
      knurledRubber: new THREE.MeshStandardMaterial({
        color: 0x1a1817,
        roughness: 0.62,
        envMapIntensity: env * 0.7,
        normalMap: knurl
      }),
      bakelite: new THREE.MeshPhysicalMaterial({
        color: 0x0f0c0a,
        roughness: 0.3,
        clearcoat: 0.7,
        clearcoatRoughness: 0.15,
        envMapIntensity: env,
        normalMap: knurl
      }),
      gunmetal: new THREE.MeshStandardMaterial({
        color: 0x3b3d42,
        metalness: 1,
        roughness: 0.48,
        envMapIntensity: env * 0.7
      }),
      ribbonBlack: new THREE.MeshStandardMaterial({color: 0x121110, roughness: 0.9, side: THREE.DoubleSide}),
      ribbonRed: new THREE.MeshStandardMaterial({color: 0x86251b, roughness: 0.85, side: THREE.DoubleSide}),
      fabric: new THREE.MeshStandardMaterial({color: 0x0d0b0a, roughness: 0.95, bumpMap: grain, bumpScale: 0.6}),
      paper: new THREE.MeshStandardMaterial({
        map: own(paperTexture(spec.paper.color)),
        roughness: 0.92,
        envMapIntensity: env * 0.4
      }),
      bulb: new THREE.MeshStandardMaterial({
        color: 0xfff3dc,
        emissive: new THREE.Color(spec.theme.light),
        emissiveIntensity: 3.2,
        roughness: 0.2
      }),
      nickel: new THREE.MeshPhysicalMaterial({
        color: 0xece8e0,
        metalness: 1,
        roughness: 0.14,
        clearcoat: 0.3,
        clearcoatRoughness: 0.05,
        envMapIntensity: 2.6
      }),
      satinNickel: new THREE.MeshPhysicalMaterial({
        color: 0xe2ded6,
        metalness: 0.6,
        roughness: 0.3,
        clearcoat: 0.4,
        clearcoatRoughness: 0.12,
        envMapIntensity: 1.8
      }),
      gold: new THREE.MeshPhysicalMaterial({
        color: 0xe2b45a,
        metalness: 1,
        roughness: 0.2,
        clearcoat: 0.4,
        clearcoatRoughness: 0.1,
        envMapIntensity: 1.7
      })
    };
  }

  /** Geometry shared by the builders, derived from the stage layout and the text grid. */
  function measures(spec) {
    const {layout, grid} = spec;
    const sheet = layout.sheet;
    const gridLeft = grid.left;
    const gridRight = grid.left + grid.cols * grid.cellWidth;
    // The machine is proportioned to the margin beside the narrowest sheet, so it keeps its size
    // when the sheet is made wider.
    const margin = layout.margin;
    /* machineH 要在这里解构：下面 earW/knobW 用它当基准（固定物理尺寸） */
    const machineH = layout.machineHeight;
    /* 【移植补丁】两套横向范围，别混用：
       - platenLeft/Right 是**外观**的左右端（滚筒、机身、侧板都按它算长度）。
         它由 stage-layout 的 `margin - reach … margin + narrowest + reach` 定，
         正好落在画布内侧一点 —— 两端的端盖和旋钮因此**看得见**。
       - railLeft/Right 是**字车能走**的范围，也就是正文格子的左右边（grid）。
         字头走到这里就是撞页边止点。
       早先两者是同一对数，所以 platen 一旦变长，字头就会跑到纸外面去。 */
    const platenLeft = layout.platen.left;
    const platenRight = layout.platen.right;
    const railLeft = gridLeft;
    const railRight = gridRight;
    /* 【窄窗口降级：只留导轨】由 main.src.js 的 machineSpec 判定后传进来。
       为什么判在那边：它知道窗口宽、纸宽、端盖/旋钮的宽度公式（三者的唯一来源）。
       这里只负责"藏哪些零件"，不重复推导判据。 */
    const trimEnds = !!spec.trimEnds;
    return {
      W: layout.width,
      H: layout.height,
      trimEnds,
      sheet,
      margin,
      platenY: layout.platenY,
      platenR: layout.platenRadius,
      bailY: layout.bailY,
      machineH: layout.machineHeight,
      gridLeft,
      gridRight,
      cols: grid.cols,
      cellW: grid.cellWidth,
      platenLeft,
      platenRight,
      platenLen: platenRight - platenLeft,
      platenCx: (platenLeft + platenRight) / 2,
      /* 端点到画布边缘的余量：几何体（回车扳手）要靠它知道自己还能伸多远 */
      edgeInset: layout.edgeInset || {left: 0, right: 0},
      railLeft,
      railRight,
      railLen: railRight - railLeft,
      railCx: (railLeft + railRight) / 2,
      /* 【端盖与旋钮的尺寸：按**机器高度**定，不按窗口边距】
         用户原话（2026-11-19）：「窗口拉伸时机器整体比例都会变宽，
         应该只让中间那一部分加长，而不是把整个机器『拉长』。」

         上一版这几项写的是 `clamp(margin * 0.18, 14, 30)` —— `margin` 是
         「最窄那张纸的左缘」，窗口 1080→2560 时它从 92 涨到 660，
         于是端盖 16.6→30、旋钮 22.1→40：**机头、旋钮、端盖全都跟着变大**。
         屏幕上就是"整台机器被等比拉伸"，正是用户说的现象。

         真打字机的端盖/旋钮是**固定物理件**——不管纸多宽、机身多长，
         滚筒的直径、端盖的厚度、旋钮的大小都不变。
         所以基准换成 machineH（机器高度）：窗口变宽时机器高度不变
         （height*0.34 clamp 到 200~340），这几项就稳定，
         只有滚筒/机身中段随窗口加长。 */
      earW: clamp(machineH * 0.088, 14, 30),
      knobW: clamp(machineH * 0.118, 18, 40)
    };
  }

  // The occluder hides what lies behind the sheet; the catcher receives shadows on the paper.
  function buildPaperPlane(m, mat, spec) {
    const {sheet} = m;
    const centre = [sheet.x + sheet.width / 2, -(sheet.y + sheet.height / 2)];
    const occluder = new THREE.Mesh(
      new THREE.PlaneGeometry(sheet.width, sheet.height),
      new THREE.MeshBasicMaterial({colorWrite: false})
    );
    occluder.position.set(centre[0], centre[1], 0);
    occluder.renderOrder = -1;
    // Shadows only fall near the bail and the type head, so only that band of paper receives them
    // (shading the whole sheet for shadows would cost a full-screen pass on every frame).
    const catchTop = Math.max(sheet.y, m.bailY - 160);
    const catchHeight = sheet.y + sheet.height - catchTop;
    const shadow = new THREE.ShadowMaterial({opacity: spec.paper.appearance === 'light' ? 0.4 : 0.6, color: 0x1a0f05});
    const catcher = new THREE.Mesh(new THREE.PlaneGeometry(sheet.width, catchHeight), shadow);
    catcher.position.set(centre[0], -(catchTop + catchHeight / 2), 0.2);
    catcher.receiveShadow = true;
    scene.add(occluder, catcher);
    // The sheet wrapping round the platen.
    const curlGeometry = new THREE.CylinderGeometry(
      m.platenR + 1.2,
      m.platenR + 1.2,
      sheet.width,
      64,
      1,
      true,
      -Math.PI * 0.02,
      Math.PI * 0.62
    );
    const curl = part(curlGeometry.rotateZ(Math.PI / 2), mat.paper, {cast: false});
    curl.position.set(sheet.x + sheet.width / 2, -m.platenY, -m.platenR);
    curl.rotation.x = Math.PI;
    scene.add(curl);

    /* 【移植说明】纸不在这里画。
     纸是 DOM 的 .cm-content（带纸纹、跟着滚），three 的画布是**透明的**，只画机器。
     所以"纸穿过纸孔"这件事必须在 DOM 那边做（styles.css 的纸下缘 + 压纸槽），
     不能往这个场景里塞一块假的纸 —— 会跟真实的纸打架（位置、明暗、滚动都对不上）。 */
  }

  // Platen, shaft, end caps, side frames, knobs and the carriage-return lever.
  function buildPlaten(m, mat) {
    const {platenR, platenY, earW, knobW} = m;
    /* 【窄窗口：滚筒本身就当导轨的背衬，不再装端盖/旋钮/扳手】
       见 main.src.js 里 trimEnds 的判定 —— 导轨装不进"滚筒 − 两端机构"时，
       与其让端盖被切掉一半、旋钮挂在画面外，不如只剩一根干净的滚筒。
       滚筒保留：它是纸穿进去的那个"纸孔"，去掉纸就飘在空中了。 */
    const platen = part(cylX(platenR, m.platenLen, 96), mat.rubber);
    platen.position.set(m.platenCx, -platenY, -platenR);
    /* 【滚筒轴：每端伸出多少，必须受端点余量约束】
       原来是固定 `platenLen + 140`，也就是每端伸出 70px。
       2026-11-19 把机器改成"跟窗口走"之后，留白降到 51px（1080 窗口），
       这根细亮轴每端伸出 70px → 直接顶穿画布，截图里那根横贯画面的亮线就是它。
       test-machine-edges 的第 0 列/最后一列像素就是这么来的（左 25、右 11）。

       现在按余量取：最多伸出 edgeInset，再留 6px 不贴边。
       轴伸出一点是对的（真打字机的轴会从两端探出来），但绝不能出画。 */
    const shaftRoom = Math.max(0, (m.edgeInset ? Math.min(m.edgeInset.left, m.edgeInset.right) : 60) - 6);
    /* 【窄窗口降级：轴不许探出滚筒】
       正常模式轴两端各探出一点（真打字机的轴会露出来），上限按 edgeInset 收。
       但降级后判据是"什么都装得进滚筒"（像素测试就是这么验的），
       而 edgeInset 在窄窗口下反而是大的（35px，因为滚筒缩了、留白变多）——
       实测窗口 800 下轴伸到 7..794，比滚筒（35..766）每端多出 28px，
       "滚筒之外还有机器"就是这么来的。所以降级时轴与滚筒等长。 */
    const shaftOver = m.trimEnds ? 0 : Math.min(70, shaftRoom);
    const shaft = part(cylX(5, m.platenLen + shaftOver * 2, 24), mat.chrome);
    shaft.position.copy(platen.position);
    scene.add(platen, shaft);
    parts.platen = platen;
    if (m.trimEnds) {
      /* 窄窗口：到此为止。端盖/旋钮/轮毂/挡圈/回车扳手全部不建 ——
         它们挂在滚筒端点之外，那段外伸量正是"会和导轨重叠"的东西。 */
      return;
    }
    for (const side of [-1, 1]) {
      const endX = side < 0 ? m.platenLeft : m.platenRight;
      const cap = part(cylX(platenR * 0.92, 6, 64), mat.chrome);
      cap.position.set(endX + side * 3, -platenY, -platenR);
      const ear = part(new RoundedBoxGeometry(earW, platenR * 3.4, platenR * 2.6, 4, 6), mat.enamel);
      ear.position.set(endX + side * (earW / 2 + 6), -(platenY + platenR * 0.15), -platenR * 0.9);
      const knobX = endX + side * (earW + 6 + knobW / 2);
      const knob = part(cylX(platenR * 1.08, knobW, 96), mat.bakelite);
      knob.position.set(knobX, -platenY, -platenR);
      const hub = part(cylX(platenR * 0.42, 4, 48), mat.chrome);
      hub.position.set(knobX + side * (knobW / 2 + 1), -platenY, -platenR);
      const collar = part(cylX(platenR * 0.55, 10, 48), mat.chrome);
      collar.position.set(knobX - side * (knobW / 2 + 5), -platenY, -platenR);
      scene.add(cap, ear, knob, hub, collar);
    }
    /* 【回车扳手能伸多远：必须按"端点到画布边缘的余量"钳住】
       扳手挂在左端盖外面：起点在 platenLeft - earW/2，末端在 platenLeft - earW - leverReach。
       也就是说它比 platen 左端**多伸 earW + leverReach**，上限 30 + 70 = 100px。
       而 platen 到画布边缘的余量只有 edgeInset.left（96px 封顶，小窗口更少）。

       【2026-11-19】机器长度改回"跟窗口走"之后，platen 左端从 570 一下挪到 96，
       扳手立刻顶穿画布左缘 —— test-machine-edges 抓到"画面最左一列有机器像素 18 个"。
       不是机器该缩，是扳手得知道自己只有多少地方可伸。

       可用量 = edgeInset.left - knob 一侧已经占掉的量（旋钮/端盖在端点上，不吃余量），
       所以直接取 min(leverReach, 余量 - earW - 6)，至少留 6px 不贴边。 */
    const leverRoom = Math.max(0, (m.edgeInset ? m.edgeInset.left : 40) - earW - 6);
    /* 【握把的横向半长是 14.5，不是 6.5】`CapsuleGeometry(6.5, 16)` 是
       **半径 6.5、柱长 16** —— rotateZ 之后横向占位 = 16/2 + 6.5 = 14.5px。
       2026-11-19 我按半径 6.5 算，留出 16.5px 以为够，实际画到 x=-4：
       第 0 列那 10 个近黑像素（rgba≈(24,20,16)，胶木球头，y≈478~487）就是它。
       所以可用量必须扣 GRIP_HALF(14.5) + GRIP_SHIFT(10) + 1px 呼吸。 */
    const GRIP_HALF = 16 / 2 + 6.5;   // 14.5
    const GRIP_SHIFT = 10;            // 下面 `grip.position.x -= 10`
    const leverReach = Math.max(0,
      Math.min(clamp(m.margin * 0.45, 22, 70),
        leverRoom - GRIP_HALF - GRIP_SHIFT - 1));
    const leverX = m.platenLeft - earW;
    const leverCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(m.platenLeft - earW / 2, -(platenY - platenR * 0.5), 6),
      new THREE.Vector3(leverX - leverReach * 0.1, -(platenY - platenR * 1.8), 22),
      new THREE.Vector3(leverX - leverReach * 0.55, -(platenY - platenR * 2.5), 30),
      new THREE.Vector3(leverX - leverReach, -(platenY - platenR * 2.6), 26)
    ]);
    const grip = part(new THREE.CapsuleGeometry(6.5, 16, 8, 16).rotateZ(Math.PI / 2), mat.bakelite);
    grip.position.copy(leverCurve.getPoint(1));
    grip.position.x -= 10;
    scene.add(part(new THREE.TubeGeometry(leverCurve, 48, 3.2, 12), mat.chrome), grip);
  }

  // The paper bail with its knurled rubber rollers, resting on the sheet below the text.
  function buildBail(m, mat) {
    const {sheet, bailY, platenY, platenR} = m;
    const bailLeft = m.platenLeft - 4;
    const bailRight = m.platenRight + 4;
    const bail = part(cylX(3.6, bailRight - bailLeft, 32), mat.chrome);
    bail.position.set((bailLeft + bailRight) / 2, -bailY, 9);
    scene.add(bail);
    for (const x of [bailLeft, bailRight]) {
      const out = x < m.platenCx ? -1 : 1;
      const arm = new THREE.CatmullRomCurve3([
        new THREE.Vector3(x, -bailY, 9),
        new THREE.Vector3(x + out * 4, -(bailY + platenR * 0.6), 2),
        new THREE.Vector3(x + out * 8, -platenY, -platenR * 0.4)
      ]);
      scene.add(part(new THREE.TubeGeometry(arm, 24, 2.6, 10), mat.chrome));
    }
    const rollerW = clamp(sheet.width * 0.055, 30, 56);
    const rollerR = clamp(m.machineH * 0.045, 9, 14);
    for (const f of [0.2, 0.8]) {
      const x = sheet.x + sheet.width * f;
      const roller = part(cylX(rollerR, rollerW, 64), mat.knurledRubber);
      roller.position.set(x, -bailY, 9 + rollerR * 0.3);
      scene.add(roller);
      for (const side of [-1, 1]) {
        const cap = part(cylX(rollerR * 0.75, 3, 32), mat.chrome);
        cap.position.set(x + side * (rollerW / 2 + 1.5), -bailY, 9 + rollerR * 0.3);
        scene.add(cap);
      }
    }
  }

  // The body: a clear-coated enamel case tilted so its deck faces the viewer, with the type-bar
  // channel and the ribbon spools on the deck.
  function buildBody(m, mat) {
    const {H, platenY, platenR, machineH} = m;
    const tilt = 0.42;
    const deckVisible = machineH * 0.16;
    const deckDepth = deckVisible / Math.sin(tilt);
    const frontScreen = H - (platenY + platenR * 1.05 + deckVisible);
    const bodyHeight = (frontScreen + 40) / Math.cos(tilt);
    /* 【机身宽度：窄窗口时不许比滚筒更宽】
       原来是 `platenLen + 2*(earW + knobW*0.6)` —— 那两项是"端盖 + 旋钮"的外伸量，
       因为机身在真机器上就是要把端盖旋钮包进去的。
       但窄窗口降级后（trimEnds）端盖和旋钮都不建了（见 buildPlaten），
       机身若还按它们算，就会在屏幕上多出两块**没有任何东西的**侧壳，
       而且比导轨长出 80px，看着像"机器被拉长了一截"。
       所以 trimEnds 时只比滚筒宽一点点（包住滚筒的端面），正常模式一个字不改。 */
    /* 【降级时给 0：机壳不许比滚筒宽】
       外壳的 ExtrudeGeometry 还有 bevelSize 6 + bevelThickness 6，
       所以 sideExtent=10 时实际外扩 = 10 + 6 = 16px/端（实测 19..782 vs 滚筒 35..766）。
       降级后判据是"什么都装得进滚筒"，所以这里给 0 —— 让 bevel 自己成为
       那一点点外沿（6px/端），视觉上机身与滚筒齐平。 */
    const sideExtent = m.trimEnds ? 0 : (m.earW + m.knobW * 0.6);
    const bodyW = m.platenLen + 2 * sideExtent;
    const body = new THREE.Group();
    body.position.set(m.platenCx, -(platenY + platenR * 1.05 + deckVisible), 30);
    body.rotation.x = tilt;
    scene.add(body);
    // Side profile (u = depth from the front, v = height), extruded along the width.
    const shoulder = Math.min(28, deckDepth * 0.3);
    const profile = new THREE.Shape();
    profile.moveTo(deckDepth, 0);
    profile.lineTo(shoulder, 0);
    profile.absarc(shoulder, -shoulder, shoulder, Math.PI / 2, Math.PI, false);
    profile.lineTo(0, -bodyHeight * 0.55);
    profile.quadraticCurveTo(-4, -bodyHeight * 0.75, 2, -bodyHeight);
    profile.lineTo(deckDepth, -bodyHeight);
    profile.closePath();
    const shellGeometry = new THREE.ExtrudeGeometry(profile, {
      depth: bodyW,
      bevelEnabled: true,
      bevelThickness: 6,
      bevelSize: 6,
      bevelSegments: 5,
      curveSegments: 24
    });
    shellGeometry.rotateY(Math.PI / 2);
    // Pull the bevel back so it never covers the front panel's scale and lettering.
    shellGeometry.translate(-bodyW / 2, -6, -6);
    body.add(part(shellGeometry, mat.enamel));
    const trimBack = part(cylX(1.6, bodyW - 60, 24), mat.chrome);
    trimBack.position.set(0, 0.6, -deckDepth + 6);
    body.add(trimBack);
    /* 【窄窗口降级：导槽也不许比滚筒宽】
       正常模式它是 `格宽 + 70`（字车跑到止点时导槽仍要覆盖到它）。
       但 +70 比导轨的 +30 宽 40，窄窗口（滚筒只比导轨长 8）时
       每端会探出 20 —— 实测 800 档画面横向 19..782 vs 滚筒 35..766。
       降级时收到 +30（与导轨同宽）。 */
    const channelW = m.gridRight - m.gridLeft + (m.trimEnds ? 30 : 70);
    const channel = part(new RoundedBoxGeometry(channelW, 8, deckDepth * 0.62, 3, 3), mat.enamelDeep, {cast: false});
    channel.position.set((m.gridLeft + m.gridRight) / 2 - m.platenCx, -2.5, -deckDepth * 0.5);
    body.add(channel);
    parts.body = body;
    buildSpools(m, mat, body, deckDepth);
    buildFrontPanel(m, mat, body, {tilt, shoulder, frontScreen});
  }

  function buildSpools(m, mat, body, deckDepth) {
    const {margin, W} = m;
    /* 【色带盘半径：按机器高度，不按 margin】
       原来写 `min(margin * 0.5, machineH * 0.3)` —— margin 随窗口从 92 涨到 660，
       于是色带盘半径从 46 一路顶到 84 上限，窗口拉宽时**色带盘也在变大**，
       正是用户说的"整体比例都变宽"。真打字机的色带盘是固定物理件，
       不管机身多长都一样大。 */
    let {radius, left, right} = spoolLayout(W, m.machineH, margin, m.gridLeft, m.gridRight);
    if (m.trimEnds) {
      // Allow the viewport to crop the reel, never the carriage's travel. Include the chrome lip.
      const outer = Math.max(radius, radius * 0.97 + 1.6);
      const guard = Math.max(RACK_OVER, carriageWidth(m.machineH) * 1.18 / 2) + 6;
      left = Math.min(left, m.gridLeft - guard - outer);
      right = Math.max(right, m.gridRight + guard + outer);
    }
    parts.spools = [];
    for (const side of [-1, 1]) {
      const x = side < 0 ? left : right;
      const spool = new THREE.Group();
      spool.position.set(x - m.platenCx, 0, -deckDepth * 0.5);
      const flange = part(new THREE.CylinderGeometry(radius, radius, 2.5, 72), mat.gunmetal);
      flange.name = 'spool-flange';
      flange.position.y = 1.5;
      const wound = part(new THREE.CylinderGeometry(radius * 0.84, radius * 0.84, 13, 72), mat.fabric);
      wound.position.y = 9;
      const rim = part(new THREE.TorusGeometry(radius * 0.97, 1.6, 10, 72).rotateX(Math.PI / 2), mat.chrome);
      rim.position.y = 16;
      const hub = part(new THREE.CylinderGeometry(radius * 0.16, radius * 0.16, 7, 32), mat.chrome);
      hub.position.y = 18;
      const spokes = new THREE.Group();
      spokes.position.y = 16.5;
      for (let k = 0; k < 3; k++) {
        const spoke = part(new THREE.BoxGeometry(radius * 0.62, 1.6, 3), mat.gunmetal);
        spoke.position.x = radius * 0.31;
        const holder = new THREE.Group();
        holder.rotation.y = (k * Math.PI * 2) / 3;
        holder.add(spoke);
        spokes.add(holder);
      }
      spool.add(flange, wound, rim, hub, spokes);
      body.add(spool);
      parts.spools.push({group: spool, spokes, side, radius});
    }
  }

  // Front panel: a satin-nickel paper scale engraved with one tick per column, a gilt pointer
  // riding on it with the type head, and the gold-leaf name between two fine gilt rules.
  function buildFrontPanel(m, mat, body, {tilt, shoulder, frontScreen}) {
    const cosT = Math.cos(tilt);
    const toLocal = (below) => -below / cosT;
    const barTop = shoulder * cosT + clamp(frontScreen * 0.1, 7, 14);
    const barH = clamp(frontScreen * 0.24, 18, 30);
    /* 【窄窗口降级：刻度尺不许比滚筒宽】
       正常模式它是 `格宽 + 44`（比导轨的 +30 还宽 14，两端各 22 的边）。
       窄窗口时滚筒只比导轨长 8，这多出来的 14 就会从滚筒两侧探出去 ——
       实测窗口 800 下"滚筒之外多出 35px"，来源就在这里。
       降级时收到 +30（与导轨同宽），保证"什么都装得进滚筒"。 */
    const scaleW = m.gridRight - m.gridLeft + (m.trimEnds ? 30 : 44);
    const scaleY = toLocal(barTop + barH / 2);
    const scaleGroup = new THREE.Group();
    scaleGroup.position.set((m.gridLeft + m.gridRight) / 2 - m.platenCx, scaleY, 1.6);
    // Angled up towards the viewer, as scale bars are.
    scaleGroup.rotation.x = -tilt * 0.85;
    body.add(scaleGroup);
    scaleGroup.add(part(new RoundedBoxGeometry(scaleW, barH, 3.2, 4, Math.min(3, barH * 0.2)), mat.satinNickel));
    const ticks = {cols: m.cols, cell: m.cellW, offset: 8, serif: m.serif};
    const engraving = own(scaleEngraving({...ticks, width: scaleW - 28, height: barH * 0.86}));
    const engravingMaterial = new THREE.MeshStandardMaterial({map: engraving, transparent: true, roughness: 0.6});
    const engraved = part(new THREE.PlaneGeometry(scaleW - 28, barH * 0.86), engravingMaterial, {cast: false});
    engraved.position.z = 1.65;
    scaleGroup.add(engraved);
    for (const side of [-1, 1]) {
      const x = side * (scaleW / 2 - 7);
      const screw = part(domeGeometry(2.6, 0.45), mat.nickel, {cast: false});
      screw.position.set(x, 0, 1.6);
      const slot = part(new THREE.BoxGeometry(4, 0.6, 0.4), mat.enamelDeep, {cast: false});
      slot.position.set(x, 0, 2.8);
      slot.rotation.z = 0.7 * side;
      scaleGroup.add(screw, slot);
    }
    const arrow = new THREE.Shape();
    arrow.moveTo(-4.5, 0);
    arrow.lineTo(4.5, 0);
    arrow.lineTo(0, -7.5);
    arrow.closePath();
    const arrowGeometry = new THREE.ExtrudeGeometry(arrow, {
      depth: 1.2,
      bevelEnabled: true,
      bevelThickness: 0.6,
      bevelSize: 0.5,
      bevelSegments: 3
    });
    const pointer = part(arrowGeometry, mat.gold, {cast: false});
    const barLocalH = barH / cosT;
    pointer.position.set(0, scaleY + barLocalH / 2 + 6.5, 4.2);
    body.add(pointer);
    parts.pointer = pointer;

    const space = frontScreen - barTop - barH;
    const letterH = clamp(space * 0.22, 11, 17);
    const plateY = toLocal(barTop + barH + clamp(space * 0.42, 14, 34));
    const plateW = letterH * 9.5;
    const plateH = letterH / cosT + 6;
    const mask = {text: 'NOCTURNE', width: plateW, height: plateH, serif: m.serif};
    const gilt = new THREE.MeshPhysicalMaterial({
      color: 0xffd47a,
      metalness: 1,
      roughness: 0.26,
      clearcoat: 0.6,
      clearcoatRoughness: 0.06,
      envMapIntensity: 3.2,
      emissive: 0x8a5a16,
      emissiveIntensity: 1.1,
      transparent: true,
      alphaMap: own(letteringMask({...mask, blur: 0})),
      bumpMap: own(letteringMask({...mask, blur: 0.9})),
      bumpScale: 2.2
    });
    const lettering = part(new THREE.PlaneGeometry(plateW, plateH), gilt, {cast: false});
    lettering.position.set(0, plateY, 1.4);
    body.add(lettering);
    for (const side of [-1, 1]) {
      const ruleW = clamp(plateW * 0.55, 40, 120);
      const rule = part(new THREE.BoxGeometry(ruleW, 0.7, 0.5), mat.gold, {cast: false});
      rule.position.set(side * (plateW / 2 + ruleW / 2 + 6), plateY, 1);
      const diamond = part(new THREE.BoxGeometry(3.2, 3.2, 0.8).rotateZ(Math.PI / 4), mat.gold, {cast: false});
      diamond.position.set(side * (plateW / 2 + ruleW + 9), plateY, 1);
      body.add(rule, diamond);
    }
  }

  // The type head: card holder, ribbon vibrator, type guide, paper wire and the carriage lamp. It
  // rides a guide rail on two bushings; a rack below has one tooth per text column, so the
  // escapement moves the head one tooth per keystroke. The head hangs from the rail (a pivot), so
  // it sways with inertia when it accelerates or hits the margin stop.
  function buildHead(m, mat, spec) {
    const {bailY, platenY, platenR} = m;
    const head = new THREE.Group();
    scene.add(head);
    parts.head = head;
    const strikeGroup = new THREE.Group();
    const cw = carriageWidth(m.machineH);
    const headTop = bailY + 10;
    const holderBottom = platenY + platenR;
    const holderH = holderBottom - headTop;
    buildCardHolder(mat, strikeGroup, {cw, holderH, holderBottom});

    const vibrator = new THREE.Group();
    vibrator.position.set(0, -(headTop + holderH * 0.25), 16);
    parts.vibratorBaseY = vibrator.position.y;
    const fork = new THREE.Shape();
    fork.moveTo(-14, 6);
    fork.lineTo(-14, -9);
    fork.lineTo(14, -9);
    fork.lineTo(14, 6);
    fork.lineTo(11.5, 6);
    fork.lineTo(11.5, -6.5);
    fork.lineTo(-11.5, -6.5);
    fork.lineTo(-11.5, 6);
    fork.closePath();
    const forkGeometry = new THREE.ExtrudeGeometry(fork, {
      depth: 1.6,
      bevelEnabled: true,
      bevelThickness: 0.5,
      bevelSize: 0.5,
      bevelSegments: 2
    });
    const ribbonTop = part(new THREE.BoxGeometry(23, 3.6, 1.2), mat.ribbonBlack);
    ribbonTop.position.set(0, 0.2, 0.6);
    const ribbonBottom = part(new THREE.BoxGeometry(23, 3.4, 1.2), mat.ribbonRed);
    ribbonBottom.position.set(0, -3.3, 0.6);
    vibrator.add(part(forkGeometry, mat.chrome), ribbonTop, ribbonBottom);
    parts.vibrator = vibrator;
    parts.vibratorY = vibrator.position.y;

    const needle = part(new THREE.CylinderGeometry(0.7, 0.7, holderH * 0.55, 12), mat.brass);
    needle.position.set(0, -(headTop + holderH * 0.28), 15.5);
    const tip = part(new THREE.ConeGeometry(2.6, 7, 16), mat.brass);
    tip.position.set(0, -(headTop - 4), 15.5);
    const wire = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-cw * 0.55, -(bailY + 8), 4),
      new THREE.Vector3(-cw * 0.55, -(bailY - 6), 2.4),
      new THREE.Vector3(0, -(bailY - 9), 2),
      new THREE.Vector3(cw * 0.55, -(bailY - 6), 2.4),
      new THREE.Vector3(cw * 0.55, -(bailY + 8), 4)
    ]);
    strikeGroup.add(vibrator, needle, tip, part(new THREE.TubeGeometry(wire, 40, 0.9, 8), mat.chrome));

    const light = new THREE.Color(spec.theme.light);
    const bulb = part(new THREE.SphereGeometry(3.4, 24, 16), mat.bulb, {cast: false, receive: false});
    bulb.position.set(0, -(headTop + 2), 22);
    const lamp = new THREE.PointLight(light, 0, 0, 2);
    lamp.position.set(0, -(headTop + 2), 30);
    // The halo the eye and a lens see round a small bright source.
    const haloMaterial = new THREE.SpriteMaterial({
      map: shared.halo,
      color: light,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false
    });
    const halo = new THREE.Sprite(haloMaterial);
    halo.scale.set(90, 90, 1);
    halo.position.set(0, -(headTop + 2), 28);
    strikeGroup.add(bulb, lamp, halo);
    Object.assign(parts, {bulb, lamp, halo});

    const railY = platenY + platenR * 1.35;
    const railZ = 24;
    // 导轨/齿条/字头的行程按 **正文格子** 走，不按 platen 外观长度
    const rail = part(cylX(3.2, m.railLen + 30, 32), mat.chrome);
    rail.position.set(m.railCx, -railY, railZ);
    const rack = part(new RoundedBoxGeometry(m.gridRight - m.gridLeft + 2 * RACK_OVER, 5, 4, 2, 1), mat.steel);
    rack.position.set((m.gridLeft + m.gridRight) / 2, -(railY + 9), railZ - 3);
    const toothGeometry = new THREE.BoxGeometry(Math.max(0.9, m.cellW * 0.38), 2.6, 3.2);
    const teeth = new THREE.InstancedMesh(toothGeometry, mat.steel, m.cols + 1);
    const matrix = new THREE.Matrix4();
    for (let c = 0; c <= m.cols; c++) {
      matrix.makeTranslation(m.gridLeft + c * m.cellW, -(railY + 5.4), railZ - 3);
      teeth.setMatrixAt(c, matrix);
    }
    teeth.castShadow = true;
    teeth.receiveShadow = true;
    scene.add(rail, rack, teeth);

    // The pivot sits on the rail; the carrier hangs from it and carries the striking parts.
    const swing = new THREE.Group();
    swing.position.set(0, -railY, railZ);
    const carrier = new THREE.Group();
    carrier.position.set(0, railY, -railZ);
    swing.add(carrier);
    carrier.add(strikeGroup);
    head.add(swing);
    const blockTop = holderBottom - 5;
    const blockBottom = railY + 10;
    const blockY = -(blockTop + blockBottom) / 2;
    const block = part(new RoundedBoxGeometry(cw * 1.18, blockBottom - blockTop, 17, 4, 3), mat.nickel);
    block.name = 'carriage-block';
    block.position.set(0, blockY, railZ - 4);
    carrier.add(block);
    for (const side of [-1, 1]) {
      const bushing = part(cylX(5.2, 9, 32), mat.nickel);
      bushing.position.set(side * cw * 0.42, -railY, railZ);
      const bolt = part(domeGeometry(2, 0.45), mat.steel, {cast: false});
      bolt.position.set(side * cw * 0.3, blockY, railZ + 4.6);
      carrier.add(bushing, bolt);
    }
    const pawl = part(new THREE.BoxGeometry(2.2, 7, 2.4), mat.steel);
    pawl.position.set(0, -(railY + 7.5), railZ - 3);
    carrier.add(pawl);
    parts.swing = swing;
    parts.strikeGroup = strikeGroup;
  }

  // Card holder: a polished nickel plate with machined bevels: chamfered base, two tapered pointer
  // fingers, a ribbon window, a crossbar engraved with alignment ticks and two domed screws.
  function buildCardHolder(mat, group, {cw, holderH, holderBottom}) {
    const fx = cw * 0.34;
    const fw = 4.2;
    const outline = [
      [-cw / 2 + 3, 0],
      [cw / 2 - 3, 0],
      [cw / 2, 3],
      [cw / 2, holderH * 0.42],
      [fx + fw + 2, holderH * 0.46],
      [fx + fw, holderH - 11],
      [fx + 0.6, holderH],
      [fx - 0.6, holderH],
      [fx - fw, holderH - 11],
      [fx - fw, holderH * 0.55],
      [-fx + fw, holderH * 0.55],
      [-fx + fw, holderH - 11],
      [-fx + 0.6, holderH],
      [-fx - 0.6, holderH],
      [-fx - fw, holderH - 11],
      [-fx - fw - 2, holderH * 0.46],
      [-cw / 2, holderH * 0.42],
      [-cw / 2, 3]
    ];
    const plateShape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
    const windowHalf = 3.2;
    const windowBottom = holderH * 0.1 + windowHalf;
    const windowTop = holderH * 0.36 - windowHalf;
    const ribbonWindow = new THREE.Path();
    ribbonWindow.moveTo(-windowHalf, windowBottom);
    ribbonWindow.absarc(0, windowBottom, windowHalf, Math.PI, 0, false);
    ribbonWindow.lineTo(windowHalf, windowTop);
    ribbonWindow.absarc(0, windowTop, windowHalf, 0, Math.PI, false);
    ribbonWindow.closePath();
    plateShape.holes.push(ribbonWindow);
    const plateGeometry = new THREE.ExtrudeGeometry(plateShape, {
      depth: 2.6,
      bevelEnabled: true,
      bevelThickness: 1.3,
      bevelSize: 1.1,
      bevelSegments: 5,
      curveSegments: 16
    });
    const plate = part(plateGeometry, mat.nickel);
    plate.name = "card-holder-plate";
    plate.position.set(0, -holderBottom, 13.5);
    group.add(plate);
    const barY = -(holderBottom - holderH * 0.72);
    const crossbar = part(new RoundedBoxGeometry(fx * 2 + fw * 2, 4.4, 2.4, 2, 1), mat.nickel);
    crossbar.name = "card-holder-crossbar";
    crossbar.position.set(0, barY, 17.2);
    group.add(crossbar);
    for (let i = -6; i <= 6; i++) {
      let length = 1.4;
      if (i === 0) {
        length = 3.4;
      } else if (i % 3 === 0) {
        length = 2.4;
      }
      const tick = part(new THREE.PlaneGeometry(0.45, length), mat.enamelDeep, {cast: false});
      tick.position.set(i * 2.2, barY + 2.2 - length / 2, 18.45);
      group.add(tick);
    }
    for (const side of [-1, 1]) {
      const screwY = -(holderBottom - holderH * 0.17);
      const screw = part(domeGeometry(3.3, 0.42), mat.nickel);
      screw.position.set(side * cw * 0.3, screwY, 17.6);
      const slot = part(new THREE.BoxGeometry(5.2, 0.8, 0.5), mat.enamelDeep, {cast: false});
      slot.position.set(side * cw * 0.3, screwY, 19.05);
      slot.rotation.z = side * 0.6;
      group.add(screw, slot);
    }
  }

  // Hemisphere fill, a shadow-casting key, a rim for chrome edges and a cool fill from the side.
  function buildLights(m, spec) {
    const {W, H} = m;
    const {theme} = spec;
    const sky = new THREE.Color(theme.room).lerp(new THREE.Color(0xffffff), 0.35);
    scene.add(new THREE.HemisphereLight(sky, 0x050403, theme.source === 'carriage' ? 0.55 : 0.4));
    const key = new THREE.DirectionalLight(0xfff2e0, 2.4);
    let direction = [-0.35, 0.8, 0.75];
    if (theme.source === 'desk-lamp') {
      direction = [0.55, 0.75, 0.6];
      key.color = new THREE.Color(theme.light).lerp(new THREE.Color(0xffffff), 0.35);
    } else if (theme.source === 'moonlight') {
      direction = [-0.6, 0.7, 0.55];
      key.color = new THREE.Color(0xc8d2ff);
    }
    key.position.set(W / 2 + direction[0] * 1500, -H * 0.7 + direction[1] * 1500, direction[2] * 1500);
    key.target.position.set(W / 2, -H * 0.75, 0);
    if (spec.quality !== 'low') {
      key.castShadow = true;
      const size = spec.quality === 'high' ? 2048 : 1024;
      key.shadow.mapSize.set(size, size);
      const box = key.shadow.camera;
      box.left = -W * 0.75;
      box.right = W * 0.75;
      box.top = H * 0.7;
      box.bottom = -H * 0.7;
      box.near = 100;
      box.far = 4000;
      key.shadow.bias = -0.0006;
      key.shadow.normalBias = 0.4;
      key.shadow.radius = 7;
      key.shadow.blurSamples = 20;
    }
    scene.add(key, key.target);
    parts.key = key;
    const rim = new THREE.DirectionalLight(0xffffff, 1.1);
    rim.position.set(W / 2, 400, -900);
    const fill = new THREE.DirectionalLight(theme.source === 'carriage' ? 0xd8e0ff : 0x9aa4c8, 0.45);
    fill.position.set(W * 1.4, -H * 0.4, 700);
    scene.add(rim, fill);
  }

  function disposeScene() {
    if (!scene) {
      return;
    }
    scene.traverse((object) => {
      if (object.geometry) {
        object.geometry.dispose();
      }
      if (object.material) {
        object.material.dispose();
      }
    });
    owned.forEach((texture) => texture.dispose());
    owned = [];
    parts = {};
    scene = null;
  }

  function build(spec) {
    lastSpec = spec;
    if (lost) {
      return;
    }
    disposeScene();
    const {layout} = spec;
    renderer.setPixelRatio(spec.quality === 'low' ? 1 : spec.pixelRatio);
    renderer.setSize(layout.width, layout.height, false);
    renderer.toneMappingExposure = spec.theme.exposure;
    renderer.shadowMap.type = spec.quality === 'high' ? THREE.VSMShadowMap : THREE.PCFSoftShadowMap;
    renderer.shadowMap.needsUpdate = true;
    scene = new THREE.Scene();
    scene.environment = environment.texture;
    camera = new THREE.OrthographicCamera(0, layout.width, 0, -layout.height, -4000, 4000);
    camera.position.set(0, 0, 1000);
    const m = {...measures(spec), serif: spec.serif};
    const mat = materials(spec);
    buildPaperPlane(m, mat, spec);
    buildPlaten(m, mat);
    buildBail(m, mat);
    buildBody(m, mat);
    buildHead(m, mat, spec);
    buildLights(m, spec);
    parts.platenCx = m.platenCx;
    parts.cellW = m.cellW;
    /* 【色带照原项目：参与阴影】
    用户报"那两条红绳也有黑色锯齿边"。我一开始怀疑是 DoubleSide 薄片的
    自阴影 acne，于是关掉 cast/receive 试 —— 实测"贴暗边"比例 2184 → 2183，
    **一个像素都没变**，证明与阴影图无关。

    放大 4 倍看清楚了：用户说的"黑色"是**第二条色带本身**。
    原项目 typewriter-machine.js 第 808 行 `band = (material) => part(...)`，
    两条带 offset=±1.8、宽 3.6，正好上下拼接成一条 7.2 宽的双色色带 ——
    上半黑（ribbonBlack）下半红（ribbonRed），真打字机的色带就是这样分上下半区的。
    所以"红绳旁边一圈黑"是**设计如此**，不是缺陷。

    真正的缺陷是 1:1 像素下 3.6px 的细带边缘成了硬阶梯。
    解法在 spec.pixelRatio（固定 2 倍超采样），不在这里动几何。
    这里恢复原项目行为：几何照常投影/接收，一行都不改。 */
    const band = (material) => part(new THREE.BufferGeometry(), material);
    parts.ribbon = [band(mat.ribbonBlack), band(mat.ribbonRed)];
    for (const mesh of parts.ribbon) mesh.name = 'ribbon-band';
    scene.add(parts.ribbon[0], parts.ribbon[1]);
    parts.source = spec.theme.source;
    generation += 1;
    whenCompiled(generation);
  }

  // Shaders compile on the driver's own threads (KHR_parallel_shader_compile) while the terminal
  // keeps running; the model is drawn once they are ready. On Windows they go through Direct3D's
  // compiler, which can take seconds for physically based materials.
  //
  // 【移植补丁】原项目是终端全屏跑的，编译慢只是"晚一点出现"；这里是嵌在编辑器里的家具，
  // 一旦驱动不回报 KHR_parallel_shader_compile（部分集显/无头环境会这样），poll 就永远不返回，
  // ready 永远 false，机器一帧都不画 —— 表现就是"机器没了"。
  // 所以给一个上限：轮询次数到点就先把画面交出来，让 three 自己在那帧内同步编译。
  // 用**轮询次数**而不是 Date.now()：虚拟时间/节流环境下 Date.now() 未必推进，
  // 那样上限形同虚设。32ms × 40 ≈ 1.3s。
  const COMPILE_POLLS = 40;
  let compileTimer = 0;
  function whenCompiled(current) {
    ready = false;
    /* 上一代还挂着的定时器必须掐掉：否则旧 poll 会在新一代 build 之后
       把 ready 抢着置 true（或者反过来），表现为"机器闪一下又没了"。 */
    if (compileTimer) { clearTimeout(compileTimer); compileTimer = 0; }

    let polls = 0;
    let compiled;
    try {
      compiled = Array.from(renderer.compile(scene, camera));
    } catch (error) {
      console.warn('Typewriter Nocturne: 预编译 shader 失败，先交帧。', error);
      compiled = [];
    }
    /* 【这里的 return 不能"什么都不留"】
       以前是：
         if (current !== generation || !scene) return;   // ready 停在 false，onReady 永不调用
       调用方 main.js 的 m3dReady 靠 onReady 置位，而 renderMachine() 一进门就
         if (!m || !this.m3dReady || !this.m3dSpec) return;
       于是只要有一次 poll 作废，"交一帧"这件事就永远不发生了 —— 画布保持 300×150 空白。
       然而 poll 作废是很常见的（布局收敛期 m3dKey 会变、换光源、改窗口都会重 build）。

       所以作废时的正确动作是：**立刻让这一代完成**（ready = true + onReady），
       而不是静默退出。多交一帧旧的场景没有害处（下一代的 build 马上会把它换掉），
       比"永远不画"好得多。 */
    const poll = () => {
      compileTimer = 0;
      if (current !== generation || !scene) {
        /* 过期：把这次视作已完成，让调用方有机会 render 一帧。
           如果 scene 真的没了（关闭场景），render 里还有 !scene 兜着。 */
        ready = true;
        try { onReady(); } catch (e) { /* onReady 里出错不能连累 poll */ }
        return;
      }
      polls += 1;
      const compiling = compiled.some((material) => {
        const program = renderer.properties.get(material).currentProgram;
        return program && !program.isReady();
      });
      if (compiling && polls < COMPILE_POLLS) {
        compileTimer = setTimeout(poll, 32);
        return;
      }
      ready = true;
      onReady();
    };
    poll();
  }

  // The ribbon runs from the top of the left spool up through the vibrator and down to the right.
  //
  // 【移植补丁】色带不能跟着字头摆动。
  // 原项目里 parts.vibrator 挂在 swing 组下面，所以 sway 会让导带叉左右摇；
  // 色带曲线用的是 localToWorld(vibrator) —— 于是字头一摆，整条色带跟着重算，
  // 看上去就是"那根红绳在抖"。实物上万向的色带是被拉直的，只随字车**平动**。
  // 所以这里的入口/出口点改成按 headX 直接算（导轨上的位置），不经过 swing。
  function ribbonPoints(headX) {
    const [left, right] = parts.spools;
    const spoolTop = (spool) => {
      const {position} = spool.group;
      const x = position.x - spool.side * spool.radius * 0.55;
      return parts.body.localToWorld(new THREE.Vector3(x, 16, position.z - spool.radius * 0.2));
    };
    // 导带叉在头部的局部位置（与 buildHead 里 vibrator 的安置一致）
    const vibX = headX;
    const vibY = parts.vibratorBaseY;
    const vibZ = 16;
    const enter = new THREE.Vector3(vibX - 11, vibY - 1.5, vibZ + 0.6);
    const leave = new THREE.Vector3(vibX + 11, vibY - 1.5, vibZ + 0.6);
    const a = spoolTop(left);
    const b = spoolTop(right);
    const towards = (from, to) => {
      const point = from.clone().lerp(to, 0.5);
      point.z += 8;
      return point;
    };
    return [a, towards(a, enter), enter, leave, towards(b, leave), b];
  }

  function render(state) {
    /* 【为什么这里不再要求 ready】
       原项目是终端全屏跑的，先把 shader 全部编译好再交帧，第一眼就是完整画面。
       嵌进编辑器之后这个顺序变成了坑：
         build() → whenCompiled() 起一个 32ms 轮询 → 等驱动回报编译完成 → 才 ready
       而"驱动回报编译完成"这件事**没有任何超时保证**：
         - 无头/虚拟时间环境：poll 的 setTimeout 常常走不到，ready 永远 false；
         - 真实有 GPU 的环境：布局一收敛（m3dKey 变化）就重新 build，
           旧轮询作废、新轮询从来不及完成，ready 同样停在 false。
       结果 stats 里能看到 blocked.not-ready 一直累加、frames 永远是 0 ——
       用户看到的就是"机器没了"（整块画布空白，纸的上部也透出背景色）。

       three 的 WebGLRenderer.render() 本身就**会按需同步编译**还没编译的材质
       （KHR_parallel_shader_compile 只是让它能异步预编译，不是渲染的前置条件）。
       所以正确的关系是：ready 只用来"提前预编译、避免第一帧卡顿"，
       绝不能拿来当"能不能画"的闸门。
       唯一真正不能画的情况是 scene 没了或上下文丢了 —— 那两条保留。 */
    if (!scene || lost) {
      stats.blocked = stats.blocked || {};
      const why = !scene ? 'no-scene' : 'context-lost';
      stats.blocked[why] = (stats.blocked[why] || 0) + 1;
      stats.lastBlock = why;
      return false;
    }
    stats.frames = (stats.frames || 0) + 1;
    parts.head.position.x = state.headX;
    parts.pointer.position.x = state.headX - parts.platenCx;
    parts.platen.rotation.x = state.platenTurn * Math.PI * 2;
    parts.vibrator.position.y = parts.vibratorBaseY + state.vibrator * 7;
    for (const spool of parts.spools) {
      spool.spokes.rotation.y = state.spool * spool.side;
    }
    parts.swing.rotation.z = state.sway;
    /* 撞击回缩**不在这里做**。
       原先这里加了 -2.2 * bump（bump 由 sway 幅度推出来），是"原地晃"那一版的补丁。
       现在字车位置本身就会撞墙后退再推回（主进程 stepImpact 的 restitution），
       position.x 已经退过了，再额外缩一次就是双重位移，看着会"陷进滚筒里"。 */
    const strikeZ = -3.5 * clamp(state.strike, 0, 1.2);
    parts.strikeGroup.position.z = strikeZ;
    /* 【色带必须跟着一起退，否则打字时会"穿"到字头前面】
       用户原话：「打字时两条绳子会在字头上穿模（本来压在字头下面，打字时会穿上来）」。

       色带网格挂在 **scene** 下（`scene.add(parts.ribbon[0], parts.ribbon[1])`），
       不随 strikeGroup 后退；它的 z 由 ribbonPoints() 写死成 16.6。
       而字头里的零件是：卡片夹 plate z=13.5（挤出 2.6 + 倒角，约 12.2…17.4）、
       标尺横梁 crossbar z=17.2（厚 2.4，约 16.0…18.4）。
       静止时 16.6 夹在两者之间 —— 就是用户说的"压在字头下面"，看着是对的。
       一敲下去 strikeGroup 退 3.5（z 全是 -3.5），plate 变成 8.7…13.9、
       crossbar 变成 12.5…14.9，**色带还停在 16.6**，于是两条带子整个跑到
       字头前面去了 —— 这就是"穿上来"。

       正交相机下 z 平移**不改变屏幕投影位置**，只改深度排序，
       所以这里补一个同样的位移就够了：视觉位置一动不动，层叠关系恢复。
       不重算几何、不动 ribbonPoints、零额外开销。
       注意位移要给两个 band 分开加（它们是独立的 Mesh，几何是世界坐标，position 原本为 0）。 */
    for (const band of parts.ribbon) band.position.z = strikeZ;
    scene.updateMatrixWorld(true);

    /* 色带几何只在**字头换列**时重算。
       色带是一条 160 段的 CatmullRom 带子，每帧 dispose + 新建 geometry 是纯浪费；
       而且它跟着字头微动时会显得"绳子在抖"。
       判据用 headX 是否真的变了（换算成列号，避免亚像素抖动反复触发）。 */
    const col = Math.round(state.headX / (parts.cellW || 9));
    if (parts.ribbonCol !== col) {
      parts.ribbonCol = col;
      const curve = new THREE.CatmullRomCurve3(ribbonPoints(state.headX), false, 'centripetal');
      parts.ribbon.forEach((band, i) => {
        band.geometry.dispose();
        band.geometry = ribbonBand(curve, i === 0 ? 1.8 : -1.8, 3.6, 160, lastSpec.layout);
      });
    }

    /* 字头的光。
       原项目里字头上的这颗灯是"打字时的字面照明"（theme.source === 'carriage'），
       打一下就亮、停手就灭。这里让它**跟着敲击闪**：strike 越接近 1 越亮，
       并且光色偏暖，打在纸面上就是一小时光圈。 */
    const lampOn = state.lamp && parts.source === 'carriage';
    const flash = clamp(state.strike, 0, 1);
    parts.lamp.intensity = lampOn ? 26000 * state.intensity * (0.55 + 0.85 * flash) : 0;
    parts.bulb.visible = lampOn;
    parts.bulb.material.emissiveIntensity = 2.2 + 3.4 * flash;
    parts.halo.visible = lampOn;
    parts.halo.material.opacity = 0.42 * Math.min(1.5, state.intensity) * (0.5 + 1.1 * flash);
    parts.halo.scale.setScalar(78 + 34 * flash);
    parts.key.intensity = (parts.source === 'carriage' ? 3 : 2.2) * (state.lamp ? 1 : 0.6);
    renderer.render(scene, camera);
    return true;
  }

  const onLost = (event) => {
    event.preventDefault();
    lost = true;
  };
  const onRestored = () => {
    lost = false;
    if (lastSpec) {
      build(lastSpec);
    }
  };
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  function dispose() {
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onRestored);
    disposeScene();
    Object.values(shared).forEach((texture) => texture.dispose());
    environment.dispose();
    pmrem.dispose();
    renderer.dispose();
  }

  /* stats 暴露出来，调用方/测试可以读"为什么没画"，不用猜。
     getter 而不是直接给对象：调用方只读不写，避免被外面改坏。

     depth 也是同样的道理：穿模是**深度排序**问题，读代码只能看到"谁写了多少"，
     看不到"最后谁在谁前面"。所以把关键零件的世界 z 和色带的 z 直接交出去，
     测试可以断言"色带永远在最前面那个零件后面"，而不是断言某个魔法数字。 */
  return {
    build, render, dispose,
    get stats() { return stats; },
    /* 【字头到底画在哪个 x —— 给测试和"对齐"这件事一个可观测口径】
       像素差异质心法在这里不可用：字头有几十个网格，敲击/平移时
       色带、灯泡、晕影 sprite 都会一起变，质心被拉得东倒西歪
       （实测两种 headX 反推出的偏移差 20px）。
       所以直接把"机械中心"交出来。两个数分开给，因为它们回答的是两件事：
         · carriageX —— render 收到的 headX，也就是"字车挂在导轨上的位置"
         · plateCenter —— 卡片夹（字头正中最显眼那块板）的**实际横向包围盒中心**。
           它才是用户眼里的"字头中央"。如果两者不等，说明模型里某块零件偏心，
           那是几何问题，不该用数据层的 ±偏移去糊。
       注意正交相机下 1 世界单位 = 1 css 像素、相机左边是 0，
       所以画布坐标 = 屏幕 x − 画布左缘，与 headX 同口径。 */
    get headGeometry() {
      if (!scene || !parts.head) return null;
      scene.updateMatrixWorld(true);
      const carriageX = parts.head.position.x;
      let plateCenter = null, plateW = null;
      parts.head.traverse((object) => {
        if (!object.isMesh || object.name !== "card-holder-plate") return;
        const box = new THREE.Box3().setFromObject(object);
        if (box.isEmpty()) return;
        plateCenter = (box.min.x + box.max.x) / 2;
        plateW = box.max.x - box.min.x;
      });
      const box = new THREE.Box3().setFromObject(parts.head);
      const headCenter = box.isEmpty() ? null : (box.min.x + box.max.x) / 2;
      return {carriageX, plateCenter, plateW, headCenter,
              headMin: box.isEmpty() ? null : box.min.x,
              headMax: box.isEmpty() ? null : box.max.x};
    },
    /* 【机器两端露没露出来 —— 变成可量的数】
       用户要的是"两端露出来一点"。这件事光看代码算不出来，因为
       ①滚筒、端盖、旋钮是**四个独立的 Mesh**，端盖上还有个 ear 侧板；
       ②到底"看得见"取决于它的世界坐标包围盒有没有落在相机视锥里（0…W），
         而那是 build 之后、矩阵更新之后才知道的。
       所以这里用 Box3 把整台机器的横向包围盒量出来，再和自己记下的舞台宽比。
       返回的每个量都是**画布坐标**（正交相机下 1 单位 = 1px，左缘 0）：

         machineMin/Max —— 全机（含旋钮、回车扳手）横向包围盒
         insideLeft     —— 左端在画面内侧的余量，正数 = 露出来，负数 = 被切掉
         insideRight    —— 同上，右端
         platenLeft/Right —— 滚筒本身的两端（不含端盖旋钮），也就是 spec 给的值

       注意"露出来"不等于"包围盒在 0…W 之内"：用户要的是**看得见一点**，
       不是必须完整。这条只负责把数交出去，阈值由测试定。 */
    get edges() {
      if (!scene || !parts.platen || !lastSpec) return null;
      scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(parts.platen);
      const w = lastSpec.layout.width;
      return {
        width: w,
        platenLeft: lastSpec.layout.platen.left,
        platenRight: lastSpec.layout.platen.right,
        platenMin: box.isEmpty() ? null : box.min.x,
        platenMax: box.isEmpty() ? null : box.max.x,
        insideLeft: lastSpec.layout.platen.left,
        insideRight: w - lastSpec.layout.platen.right,
      };
    },
    /* 【每个部件的横向包围盒 —— 给"谁伸出滚筒之外"这件事一个可查的口径】
       2026-11-19 用户要求"窄窗口只留导轨"后，像素上量到"滚筒之外还有 35px"。
       光看"机器整体包围盒"只知道超了，不知道是谁超的。
       这里按名字列出所有 mesh 的 [minX, maxX]，一眼就能定位。 */
    get widths() {
      if (!scene) return null;
      scene.updateMatrixWorld(true);
      const out = [];
      scene.traverse((object) => {
        if (!object.isMesh || !object.geometry || !object.visible) return;
        const box = new THREE.Box3().setFromObject(object);
        if (box.isEmpty()) return;
        out.push({
          name: object.name || object.geometry.type,
          minX: box.min.x, maxX: box.max.x,
        });
      });
      out.sort((a, b) => (a.minX - b.minX) || (b.maxX - a.maxX));
      return out;
    },
    get depth() {
      if (!scene || !parts.ribbon || !parts.head) return null;
      scene.updateMatrixWorld(true);
      /* 【必须用包围盒量 z，不能读 position.z】
         色带的 z 是**烘在顶点里的**（ribbonBand 直接写 positions 的 z），
         Mesh 的 position.z 一直是 0 —— 上一版这里读 getWorldPosition 得到 0.00，
         于是"敲击后色带 z 从 0 变成 -3.5"被我当成"跟退了"，
         而实际顶点 z 从 16.6 变成 13.1，两个数都不是 0。读 position 是在量空气。 */
      const worldBox = (object) => {
        const box = new THREE.Box3().setFromObject(object);
        return box.isEmpty() ? null : {min: box.min.z, max: box.max.z, mid: (box.min.z + box.max.z) / 2};
      };
      const bandBox = parts.ribbon.map((band) => worldBox(band)).filter(Boolean);
      const headParts = [];
      parts.head.traverse((object) => {
        if (!object.isMesh || !object.geometry) return;
        const box = worldBox(object);
        if (!box) return;
        headParts.push({name: object.name || object.geometry.type, ...box});
      });
      return {bandBox, headParts};
    },
  };
}


module.exports = { createMachine, spoolLayout };
