"use client";

import React from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

const tooltipStyle = {
  borderRadius: "8px",
  border: "1px solid #334155",
  backgroundColor: "#0f172a",
  color: "#f8fafc",
  fontSize: "12px",
};

export function PerformanceTrendChart({
  data,
}: {
  data: { attempt: string; title: string; score: number }[];
}) {
  return (
    <div className="h-60 w-full min-w-0">
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <AreaChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
          <XAxis dataKey="attempt" tick={{ fontSize: 11 }} stroke="#64748b" />
          <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} stroke="#64748b" />
          <Tooltip
            formatter={(value: number) => [`${value}%`, "Score"]}
            contentStyle={tooltipStyle}
          />
          <Area
            type="monotone"
            dataKey="score"
            stroke="#0d9488"
            fill="#14b8a6"
            fillOpacity={0.2}
            strokeWidth={2.5}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function MetricBarChart({
  data,
  xKey,
  yKey,
  color = "#4f46e5",
}: {
  data: Record<string, string | number>[];
  xKey: string;
  yKey: string;
  color?: string;
}) {
  return (
    <div className="h-56 w-full min-w-0">
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <BarChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
          <XAxis dataKey={xKey} tick={{ fontSize: 11 }} stroke="#64748b" />
          <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} stroke="#64748b" />
          <Tooltip
            formatter={(value: number) => [`${value}%`, "Accuracy"]}
            contentStyle={tooltipStyle}
          />
          <Bar dataKey={yKey} fill={color} radius={[6, 6, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
