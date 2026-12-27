import React, { useRef, useState, useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { formatCurrency } from '../../utils/tradeCalculations';
import { useJournalChartTheme } from '../../utils/journalTheme';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Filler,
  Tooltip
} from 'chart.js';
import zoomPlugin from 'chartjs-plugin-zoom';
import { Line } from 'react-chartjs-2';
import { RotateCcw } from 'lucide-react';
import WidgetTimeRangeDropdown from './WidgetTimeRangeDropdown';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Filler, Tooltip, zoomPlugin);

// Custom TradingView-style vertical dotted crosshair plugin
const crosshairPlugin = {
  id: 'tvCrosshairProfit',
  afterDraw: (chart) => {
    if (chart.tooltip?._active && chart.tooltip._active.length) {
      const activePoint = chart.tooltip._active[0];
      const ctx = chart.ctx;
      const x = activePoint.element.x;
      const topY = chart.chartArea.top;
      const bottomY = chart.chartArea.bottom;

      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1;
      ctx.moveTo(x, topY);
      ctx.lineTo(x, bottomY);
      ctx.stroke();
      ctx.restore();
    }
  }
};

const checkIsZoomed = (chart) => {
  if (!chart) return false;
  const xScale = chart.scales?.x;
  if (!xScale) return false;
  const totalItems = chart.data?.labels?.length || 0;
  if (totalItems <= 1) return false;
  if (xScale.min <= 0 && xScale.max >= totalItems - 1) {
    return false;
  }
  return typeof chart.isZoomedOrPanned === 'function' ? chart.isZoomedOrPanned() : false;
};

export default function ProfitStepChart() {
  const { activeAccount, metrics, allMetrics = metrics } = useTradeData();
  const chartTheme = useJournalChartTheme();
  const curr = activeAccount?.currency || 'USD';
  const chartRef = useRef(null);
  const [chartStyle, setChartStyle] = useState('step'); // Default to 'step' per reference
  const [isZoomed, setIsZoomed] = useState(false);
  const [timeRange, setTimeRange] = useState('ALL');

  // If timeRange is 'CUSTOM', display data according to global selected range set from the nav bar (metrics)
  // Otherwise ('ALL', '1D', '1W', '1M', '1Y'), base on allMetrics (or metrics fallback)
  const filteredCurveData = useMemo(() => {
    if (timeRange === 'CUSTOM') {
      return metrics.balanceCurve || [];
    }

    const fullCurve = allMetrics.balanceCurve || metrics.balanceCurve || [];
    if (!fullCurve.length || timeRange === 'ALL') return fullCurve;

    const maxTime = Math.max(...fullCurve.map(pt => (pt.time instanceof Date ? pt.time.getTime() : new Date(pt.time).getTime())));
    let startTime = 0;

    if (timeRange === '1D') startTime = maxTime - 86400000;
    else if (timeRange === '1W') startTime = maxTime - 7 * 86400000;
    else if (timeRange === '1M') startTime = maxTime - 30 * 86400000;
    else if (timeRange === '1Y') startTime = maxTime - 365 * 86400000;

    const filtered = fullCurve.filter(pt => {
      const t = pt.time instanceof Date ? pt.time.getTime() : new Date(pt.time).getTime();
      return t >= startTime;
    });

    return filtered.length > 0 ? filtered : [fullCurve[fullCurve.length - 1]];
  }, [timeRange, metrics.balanceCurve, allMetrics.balanceCurve]);

  // Derived metrics for selected window
  const displayedNetPnL = useMemo(() => {
    if (timeRange === 'CUSTOM') return metrics.netPnL || 0;
    if (timeRange === 'ALL') return allMetrics.netPnL ?? metrics.netPnL ?? 0;
    if (!filteredCurveData.length) return 0;
    if (filteredCurveData.length === 1) return filteredCurveData[0].profit || 0;
    return (filteredCurveData[filteredCurveData.length - 1].profit || 0) - (filteredCurveData[0].profit || 0);
  }, [timeRange, filteredCurveData, metrics.netPnL, allMetrics.netPnL]);

  const { labels, dates, values } = useMemo(() => {
    const lbls = [];
    const dts = [];
    const vals = [];

    filteredCurveData.forEach(pt => {
      const d = pt.time instanceof Date ? pt.time : new Date(pt.time);
      const m = d.toLocaleString('en-US', { month: 'short' });
      const day = d.getDate();
      lbls.push(`${m} ${day}`);
      dts.push(d);
      vals.push(pt.profit);
    });

    return { labels: lbls, dates: dts, values: vals };
  }, [filteredCurveData]);

  const userTimezone = useMemo(() => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const city = tz.split('/').pop().replace(/_/g, ' ');
      const offsetMins = -new Date().getTimezoneOffset();
      const sign = offsetMins >= 0 ? '+' : '-';
      const hrs = String(Math.floor(Math.abs(offsetMins) / 60)).padStart(2, '0');
      const mins = String(Math.abs(offsetMins) % 60).padStart(2, '0');
      return `${city} (UTC${sign}${hrs}:${mins})`;
    } catch {
      return 'UTC+5:30';
    }
  }, []);

  const handleResetZoom = () => {
    if (chartRef.current) {
      chartRef.current.resetZoom();
      setIsZoomed(false);
    }
  };

  const isNetWin = (displayedNetPnL || 0) >= 0;
  const strokeColor = isNetWin ? chartTheme.win : chartTheme.loss;
  const fillRgba = isNetWin ? '34, 197, 94' : '239, 68, 68';

  const data = {
    labels,
    datasets: [
      {
        label: 'Net Profit',
        data: values,
        stepped: chartStyle === 'step' ? 'after' : false,
        tension: chartStyle === 'line' ? 0.15 : 0,
        borderColor: strokeColor,
        borderWidth: 1.75,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointHoverBackgroundColor: strokeColor,
        pointHoverBorderColor: '#FFFFFF',
        pointHoverBorderWidth: 2,
        fill: true,
        backgroundColor: (context) => {
          const chart = context.chart;
          const { ctx, chartArea } = chart;
          if (!chartArea) return null;
          const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
          gradient.addColorStop(0, `rgba(${fillRgba}, 0.25)`);
          gradient.addColorStop(0.7, `rgba(${fillRgba}, 0.05)`);
          gradient.addColorStop(1, `rgba(${fillRgba}, 0.00)`);
          return gradient;
        },
      }
    ]
  };

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: {
      mode: 'index',
      intersect: false,
    },
    plugins: {
      legend: { display: false },
      zoom: {
        limits: {
          x: { min: 'original', max: 'original' }
        },
        pan: {
          enabled: true,
          mode: 'x',
          modifierKey: null,
          onPan: ({ chart }) => setIsZoomed(checkIsZoomed(chart)),
          onPanComplete: ({ chart }) => setIsZoomed(checkIsZoomed(chart))
        },
        zoom: {
          wheel: {
            enabled: true,
            speed: 0.1,
          },
          pinch: {
            enabled: true,
          },
          mode: 'x',
          onZoom: ({ chart }) => setIsZoomed(checkIsZoomed(chart)),
          onZoomComplete: ({ chart }) => setIsZoomed(checkIsZoomed(chart))
        }
      },
      tooltip: {
        enabled: true,
        backgroundColor: chartTheme.bgElevated,
        borderColor: chartTheme.borderDefault,
        borderWidth: 1,
        titleColor: chartTheme.textMuted,
        titleFont: { size: 10, family: 'Inter, system-ui, sans-serif', weight: 'normal' },
        bodyColor: chartTheme.textPrimary,
        bodyFont: { size: 11.5, family: 'JetBrains Mono, monospace', weight: 'bold' },
        padding: 9,
        cornerRadius: 6,
        displayColors: false,
        callbacks: {
          title: (items) => {
            if (!items.length) return '';
            const idx = items[0].dataIndex;
            const dt = dates[idx];
            if (!dt) return '';
            const fullDate = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
            const fullTime = dt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
            return `${fullDate}, ${fullTime} · ${userTimezone}`;
          },
          label: (ctx) => {
            const val = Number(ctx.parsed.y).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            const sign = ctx.parsed.y > 0 ? '+' : '';
            return `●  Profit:         ${sign}${curr} ${val}`;
          }
        }
      }
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono, monospace', size: 9.5 },
          maxRotation: 0,
          autoSkip: true,
          maxTicksLimit: 9
        },
        border: { display: false }
      },
      y: {
        position: 'right',
        grid: {
          color: (ctx) => (ctx.tick.value === 0 ? chartTheme.borderDefault : chartTheme.borderSubdued),
          drawBorder: false,
          borderDash: (ctx) => (ctx.tick.value === 0 ? [] : [3, 3]),
          lineWidth: (ctx) => (ctx.tick.value === 0 ? 1.5 : 1)
        },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono, monospace', size: 9.5 },
          callback: (val) => `${Number(val).toFixed(2)}`
        },
        border: { display: false }
      }
    }
  };

  return (
    <div className="bento-card p-3.5 flex flex-col justify-between h-full select-none">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <span className="text-[10.5px] font-medium text-muted block uppercase tracking-wider">Profit</span>
          <div className={`text-xl font-mono font-bold tracking-tight mt-0.5 ${
            isNetWin ? 'text-win' : 'text-loss'
          }`}>
            {isNetWin ? '+' : ''}{formatCurrency(displayedNetPnL, curr)}
          </div>
        </div>

        {/* Action Controls: Reset Zoom + Time Range Dropdown + Line/Step toggle */}
        <div className="flex items-center gap-1.5">
          {isZoomed && (
            <button
              type="button"
              onClick={handleResetZoom}
              className="flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono font-medium bg-surface-hover text-primary border border-border/80 hover:bg-surface-inset transition cursor-pointer"
              title="Reset Zoom & Pan (or double click chart)"
            >
              <RotateCcw size={10} />
              <span>Reset</span>
            </button>
          )}

          <WidgetTimeRangeDropdown
            selectedRange={timeRange}
            onChangeRange={(r) => {
              setTimeRange(r);
              handleResetZoom();
            }}
          />

          <div className="flex items-center bg-surface-inset p-0.5 rounded-lg border border-border/80 text-[10px] font-mono">
            <button
              type="button"
              onClick={() => setChartStyle('step')}
              className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                chartStyle === 'step'
                  ? 'bg-surface text-primary shadow-sm font-semibold'
                  : 'text-muted hover:text-secondary'
              }`}
            >
              Step
            </button>
            <button
              type="button"
              onClick={() => setChartStyle('line')}
              className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                chartStyle === 'line'
                  ? 'bg-surface text-primary shadow-sm font-semibold'
                  : 'text-muted hover:text-secondary'
              }`}
            >
              Line
            </button>
          </div>
        </div>
      </div>

      {/* Step-Line Area Chart Canvas */}
      <div 
        className="flex-1 min-h-[95px] w-full mt-1 relative cursor-crosshair"
        onDoubleClick={handleResetZoom}
        title="Scroll to zoom in/out • Click & drag to pan left/right • Double-click to reset"
      >
        {values.length > 0 ? (
          <Line
            ref={chartRef}
            data={data}
            options={options}
            plugins={[crosshairPlugin]}
          />
        ) : (
          <div className="h-full flex items-center justify-center text-xs text-muted font-mono">
            No profit curve data available
          </div>
        )}
      </div>
    </div>
  );
}
