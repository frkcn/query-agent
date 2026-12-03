import { useEffect, useRef } from 'react'

/**
 * A slowly moving watercolor, painted by a fragment shader: domain-warped noise fields become
 * pigment washes that multiply onto paper, with darker rims where pigment pools. It blooms in
 * over the first seconds, then drifts. Reduced motion renders one finished frame.
 */
const FRAG = `
precision highp float;
uniform vec2 u_res;
uniform float u_time;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 6; i++) { v += a * noise(p); p = m * p; a *= 0.5; }
  return v;
}
// One pigment wash: a soft body plus a darker rim where the pigment dries at the edge.
vec3 wash(vec3 base, vec3 pigment, float field, float thresh, float soft, float strength) {
  float body = smoothstep(thresh, thresh + soft, field);
  float rim = smoothstep(thresh, thresh + soft * 0.2, field) - smoothstep(thresh + soft * 0.2, thresh + soft * 0.7, field);
  float a = (body * 0.42 + rim * 0.34) * strength;
  return base * mix(vec3(1.0), pigment, a);
}
void main() {
  vec2 uv = gl_FragCoord.xy / u_res.y * 0.75;
  float t = u_time * 0.014;
  float bloom = smoothstep(0.0, 7.0, u_time);       // paints itself in
  float lift = (1.0 - bloom) * 0.35;

  vec2 q = vec2(fbm(uv * 1.3 + vec2(0.0, t)), fbm(uv * 1.3 + vec2(5.2, -t)));
  vec2 r = vec2(fbm(uv * 1.5 + 3.0 * q + vec2(1.7, 9.2) + t * 0.7),
                fbm(uv * 1.5 + 3.0 * q + vec2(8.3, 2.8) - t * 0.5));

  // Pigment gathers toward the middle and leaves the paper's edges open.
  vec2 c0 = gl_FragCoord.xy / u_res - vec2(0.55, 0.5);
  float centre = 0.4 * dot(c0, c0);

  vec3 paper = vec3(0.957, 0.937, 0.898);
  vec3 col = paper;
  col = wash(col, vec3(0.62, 0.72, 0.88), fbm(uv * 0.8 + 3.0 * q + 8.0) - centre, 0.47 + lift, 0.12, 1.0);   // blue
  col = wash(col, vec3(0.94, 0.72, 0.44), fbm(uv * 1.0 + 2.5 * r) - centre, 0.55 + lift, 0.11, 0.9);         // ochre (our amber)
  col = wash(col, vec3(0.88, 0.62, 0.56), fbm(uv * 1.2 + 2.0 * r.yx + 4.0) - centre, 0.55 + lift, 0.10, 1.0); // rose
  col = wash(col, vec3(0.60, 0.71, 0.63), fbm(uv * 1.6 + r * 1.5 - t) - centre, 0.58 + lift, 0.09, 0.9);     // sage

  // Cold-press paper: fine grain and a softer fibre.
  float grain = hash(gl_FragCoord.xy) * 0.035 + noise(gl_FragCoord.xy * 0.33) * 0.03;
  col *= 1.0 - grain;
  vec2 c = gl_FragCoord.xy / u_res - 0.5;
  col *= 1.0 - dot(c, c) * 0.3;
  gl_FragColor = vec4(col, 1.0);
}`

const VERT = `
attribute vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type)
  if (!s) return null
  gl.shaderSource(s, src)
  gl.compileShader(s)
  if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return s
  console.error('watercolor shader:', gl.getShaderInfoLog(s))
  return null
}

export function Watercolor({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const gl = canvas?.getContext('webgl', { antialias: false, premultipliedAlpha: false })
    if (!canvas || !gl) return
    const vs = compile(gl, gl.VERTEX_SHADER, VERT)
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG)
    const prog = gl.createProgram()
    if (!vs || !fs || !prog) return
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL call, not a React hook
    gl.useProgram(prog)

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(prog, 'p')
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    const uRes = gl.getUniformLocation(prog, 'u_res')
    const uTime = gl.getUniformLocation(prog, 'u_time')

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      canvas.width = Math.max(1, Math.floor(canvas.clientWidth * dpr))
      canvas.height = Math.max(1, Math.floor(canvas.clientHeight * dpr))
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.uniform2f(uRes, canvas.width, canvas.height)
    }
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)
    resize()

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const start = performance.now()
    let raf = 0
    const frame = (now: number) => {
      gl.uniform1f(uTime, still ? 40 : (now - start) / 1000)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      if (!still) raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      // Free our objects but keep the context: StrictMode re-runs this effect on the same canvas.
      gl.deleteBuffer(buf)
      gl.deleteProgram(prog)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
    }
  }, [])

  return (
    <canvas
      ref={ref}
      // Fallback wash if WebGL is unavailable.
      className={`bg-[radial-gradient(60%_50%_at_30%_30%,#cfdcf0,transparent),radial-gradient(50%_45%_at_70%_65%,#efc99a,transparent),#f4efe5] ${className ?? ''}`}
    />
  )
}
