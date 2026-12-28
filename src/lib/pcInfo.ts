// What the monitor window and its saved file say about the PC. Pure.

import type { HardwareInfo } from "../types/studio";
import { formatMb } from "./telemetry";

export interface PcSection {
  title: string;
  rows: [label: string, value: string][];
}

const ARCH: Record<string, string> = { x86_64: "x64", aarch64: "ARM64" };

/**
 * The PC in a few sections; a value Windows does not give is left out. Nothing here may name the
 * PC or its owner (host name, account, serial number, folders): the file is meant to be shared.
 */
export function pcSections(hw: HardwareInfo): PcSection[] {
  const rows = (list: [string, string | null | undefined | false][]) => list.filter((r): r is [string, string] => Boolean(r[1]));
  const cores = [hw.physicalCores && `${hw.physicalCores} cores`, `${hw.logicalCores} threads`].filter(Boolean).join(", ");
  return [
    {
      title: "PC",
      rows: rows([
        ["Model", hw.pcModel],
        ["System", [`${hw.osName} ${hw.osVersion}`, hw.osRelease, ARCH[hw.arch] ?? hw.arch].filter(Boolean).join(", ")],
        ["RAM", `${hw.totalRamGb} GB`],
        ["BIOS", hw.biosVersion],
      ]),
    },
    {
      title: "Processor",
      rows: rows([
        ["Name", hw.cpuBrand],
        ["Cores", cores],
        ["Clock", hw.cpuMhz ? `${(hw.cpuMhz / 1000).toFixed(2)} GHz` : null],
        ["Instructions", hw.cpuFeatures.join(", ")],
      ]),
    },
    ...hw.adapters
      .filter((a) => a.isHardware)
      .map((a) => ({
        title: a.kind,
        rows: rows([
          ["Name", a.name],
          ["Memory", !a.isDiscreteGpu ? "shares the RAM" : a.dedicatedMb ? formatMb(a.dedicatedMb) : null],
          ["Driver", a.driverVersion],
        ]),
      })),
  ];
}
