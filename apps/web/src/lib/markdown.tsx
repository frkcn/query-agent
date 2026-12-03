import { cjk } from '@streamdown/cjk'
import { createCodePlugin } from '@streamdown/code'
import { math } from '@streamdown/math'
import { createMermaidPlugin } from '@streamdown/mermaid'
import type { ComponentProps } from 'react'
import { defaultRehypePlugins, type MermaidErrorComponentProps, Streamdown } from 'streamdown'

/** Dark only (decision 15): both Shiki slots use the dark theme. */
const code = createCodePlugin({ themes: ['github-dark', 'github-dark'] })
const mermaid = createMermaidPlugin({
  config: {
    theme: 'base',
    themeVariables: {
      darkMode: true,
      background: '#111111',
      primaryColor: '#1A1A1A',
      primaryTextColor: '#EDEDED',
      lineColor: '#5A5A5A',
      primaryBorderColor: '#3A3A3A',
      textColor: '#A1A1A1',
      fontFamily: 'Inter Variable, system-ui, sans-serif',
      fontSize: '13px',
      pie1: '#E8A857',
      pie2: '#6B6B6B',
      pie3: '#4A4A4A',
      pie4: '#3A3A3A',
      xyChart: {
        backgroundColor: '#111111',
        titleColor: '#A1A1A1',
        xAxisLabelColor: '#858585',
        xAxisTitleColor: '#858585',
        xAxisTickColor: '#2E2E2E',
        xAxisLineColor: '#2E2E2E',
        yAxisLabelColor: '#858585',
        yAxisTitleColor: '#858585',
        yAxisTickColor: '#2E2E2E',
        yAxisLineColor: '#2E2E2E',
        plotColorPalette: '#E8A857',
      },
    },
    xyChart: {
      height: 320,
      titleFontSize: 14,
      xAxis: { labelFontSize: 11 },
      yAxis: { labelFontSize: 11 },
    },
  } as never,
})
const plugins = { code, mermaid, math, cjk }

/**
 * A chart block arrives a few characters at a time; until it is complete mermaid cannot parse
 * it. Show a quiet placeholder instead of a parser error; a finished but broken block falls back
 * to its source.
 */
function ChartFallback({ chart, streaming }: MermaidErrorComponentProps & { streaming: boolean }) {
  if (streaming) {
    return (
      <div className="flex h-24 items-center justify-center rounded-lg text-ui text-fg-3">
        <span className="shimmer">Drawing chart…</span>
      </div>
    )
  }
  return (
    <pre className="overflow-auto rounded-lg bg-canvas p-3 text-xs text-fg-3">
      <code>{chart}</code>
    </pre>
  )
}
const StreamingFallback = (p: MermaidErrorComponentProps) => <ChartFallback {...p} streaming />
const StaticFallback = (p: MermaidErrorComponentProps) => <ChartFallback {...p} streaming={false} />

/**
 * Agent answers: markdown with code (Shiki), mermaid charts, KaTeX math and CJK line breaking.
 * Charts are mermaid blocks in the text; nothing here draws SVG by hand.
 */
type StreamdownProps = ComponentProps<typeof Streamdown>
const DEFAULT_REHYPE = Object.values(defaultRehypePlugins)

export function Markdown({
  text,
  streaming,
  rehypePlugins,
  components,
  tableMaxHeight,
}: {
  text: string
  streaming?: boolean
  /** Extra rehype plugins, run after Streamdown's own (raw, sanitize, harden). */
  rehypePlugins?: NonNullable<StreamdownProps['rehypePlugins']>
  components?: StreamdownProps['components']
  tableMaxHeight?: StreamdownProps['tableMaxHeight']
}) {
  return (
    <Streamdown
      className="answer text-sm leading-[1.65] text-fg"
      plugins={plugins}
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={streaming ?? false}
      shikiTheme={['github-dark', 'github-dark']}
      mermaid={{ errorComponent: streaming ? StreamingFallback : StaticFallback }}
      {...(rehypePlugins ? { rehypePlugins: [...DEFAULT_REHYPE, ...rehypePlugins] } : {})}
      {...(components ? { components } : {})}
      {...(tableMaxHeight !== undefined ? { tableMaxHeight } : {})}
      controls={{
        table: true,
        code: true,
        mermaid: { download: true, copy: true, fullscreen: true, panZoom: false },
      }}
    >
      {text}
    </Streamdown>
  )
}
