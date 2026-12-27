import React, { useRef, useState, useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { useJournalChartTheme } from '../../utils/journalTheme';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Tooltip
} from 'chart.js';
import zoomPlugin from 'chartjs-plugin-zoom';
import { Bar } from 'react-chartjs-2';
import { RotateCcw } from 'lucide-react';
import WidgetTimeRangeDropdown from './WidgetTimeRangeDropdown';

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip, zoomPlugin);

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

export default function TradeCountChart() {
  const { metrics, allMetrics = metrics } = useTradeData();
  const chartTheme = useJournalChartTheme();
  const chartRef = useRef(null);
  const [isZoomed, setIsZoomed] = useState(false);
  const [timeRange, setTimeRange] = useState('ALL');

  // Filter daily keys and aggregate trades by day
  const { labels, fullDates, counts, displayedTrades } = useMemo(() => {
    const map = (timeRange === 'CUSTOM' ? metrics.dailyMap : (allMetrics.dailyMap || metrics.dailyMap)) || {};
    const sortedKeys = Object.keys(map).sort();
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    let activeKeys = sortedKeys;
    if (timeRange !== 'ALL' && timeRange !== 'CUSTOM' && sortedKeys.length > 0) {
      const maxTime = new Date(sortedKeys[sortedKeys.length - 1] + 'T23:59:59').getTime();
      let startTime = 0;

      if (timeRange === '1D') startTime = maxTime - 86400000;
      else if (timeRange === '1W') startTime = maxTime - 7 * 86400000;
      else if (timeRange === '1M') startTime = maxTime - 30 * 86400000;
      else if (timeRange === '1Y') startTime = maxTime - 365 * 86400000;

      activeKeys = sortedKeys.filter(dateStr => {
        const t = new Date(dateStr + 'T12:00:00').getTime();
        return t >= startTime;
      });
    }

    const lbls = [];
    const fDates = [];
    const cnts = [];
    let sumTrades = 0;

    activeKeys.forEach(dateStr => {
      const parts = dateStr.split('-');
      if (parts.length === 3) {
        const y = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10) - 1;
        const d = parseInt(parts[2], 10);
        lbls.push(`${monthNames[m]} ${d}`);
        fDates.push(new Date(y, m, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }));
        const c = map[dateStr]?.tradesCount || 0;
        cnts.push(c);
        sumTrades += c;
      }
    });

    let totalInWindow = sumTrades;
    if (timeRange === 'CUSTOM') {
      totalInWindow = metrics.totalTrades ?? sumTrades;
    } else if (timeRange === 'ALL') {
      totalInWindow = allMetrics.totalTrades ?? metrics.totalTrades ?? sumTrades;
    }

    return { labels: lbls, fullDates: fDates, counts: cnts, displayedTrades: totalInWindow };
  }, [metrics.dailyMap, metrics.totalTrades, allMetrics.dailyMap, allMetrics.totalTrades, timeRange]);

  const handleResetZoom = () => {
    if (chartRef.current) {
      chartRef.current.resetZoom();
      setIsZoomed(false);
    }
  };

  const chartData = {
    labels,
    datasets: [
      {
        label: 'Trades',
        data: counts,
        backgroundColor: chartTheme.accent,
        hoverBackgroundColor: chartTheme.accent,
        borderRadius: 3,
        barPercentage: 0.75,
        categoryPercentage: 0.85,
      }
    ]
  };

  const options = {
    responsive: true,
    maintainAspectRatio: false,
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
            return fullDates[idx] || '';
          },
          label: (ctx) => {
            const count = ctx.parsed.y;
            return `●  Trades:         ${count} trade${count === 1 ? '' : 's'}`;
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
          maxTicksLimit: 8
        },
        border: { display: false }
      },
      y: {
        position: 'right',
        grid: {
          color: chartTheme.borderSubdued,
          drawBorder: false,
          borderDash: [3, 3]
        },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono, monospace', size: 9.5 },
          stepSize: 1,
          precision: 0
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
          <span className="text-[10.5px] font-medium text-muted block uppercase tracking-wider">Trade Count</span>
          <div className="text-xl font-mono font-bold tracking-tight mt-0.5 text-primary">
            {displayedTrades}
          </div>
        </div>

        {/* Action Controls: Reset Zoom + Time Range Dropdown */}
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
        </div>
      </div>

      {/* Chart Canvas */}
      <div 
        className="flex-1 min-h-[95px] w-full mt-1 relative cursor-crosshair"
        onDoubleClick={handleResetZoom}
        title="Scroll to zoom in/out • Click & drag to pan left/right • Double-click to reset"
      >
        {labels.length > 0 ? (
          <Bar ref={chartRef} data={chartData} options={options} />
        ) : (
          <div className="h-full flex items-center justify-center text-xs text-muted font-mono">
            No trade activity
          </div>
        )}
      </div>
    </div>
  );
}
