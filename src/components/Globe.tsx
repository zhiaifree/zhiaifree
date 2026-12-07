import { onCleanup, onMount } from "solid-js";
import * as d3 from "d3";
import worldData from "../lib/world.json";
import chinaData from "../lib/china.json";

interface GlobeProps {
  /** 缩放倍数，1 = 撑满可用空间 */
  scale?: number;
  /** 地球直径上限（CSS px），contain 模式下生效 */
  maxSize?: number;
  /** contain = 完整放进容器；cover = 铺满容器，超出部分被裁掉 */
  fit?: "contain" | "cover";
  /** 外层容器额外的 class，决定它占多大空间 */
  class?: string;
}

/**
 * Douglas-Peucker 抽稀。
 *
 * 省界原始数据有两万多个点，浏览器每重绘一次就要把这些路径重新细分一遍，
 * 这是旋转卡顿的主因。0.05° 的误差在地球尺寸下不到 0.1px，肉眼看不出来，
 * 但点数能砍到四分之一，绘制开销跟着降一大截。
 */
function simplifyRing(ring: number[][], tolerance: number) {
  if (ring.length < 3) return ring;

  // 跨 180° 经线的环（比如俄罗斯）不能抽稀，否则直线会横穿整张地图
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const point of ring) {
    if (point[0] < minLon) minLon = point[0];
    if (point[0] > maxLon) maxLon = point[0];
  }
  if (maxLon - minLon > 180) return ring;

  const keep = new Uint8Array(ring.length);
  keep[0] = 1;
  keep[ring.length - 1] = 1;
  const toleranceSq = tolerance * tolerance;
  const stack: number[] = [0, ring.length - 1];

  while (stack.length) {
    const end = stack.pop() as number;
    const start = stack.pop() as number;
    const [x1, y1] = ring[start];
    const [x2, y2] = ring[end];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSq = dx * dx + dy * dy;
    let maxDistance = -1;
    let index = -1;

    for (let i = start + 1; i < end; i++) {
      const [px, py] = ring[i];
      let t = lengthSq === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / lengthSq;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = x1 + t * dx;
      const qy = y1 + t * dy;
      const distance = (px - qx) ** 2 + (py - qy) ** 2;
      if (distance > maxDistance) {
        maxDistance = distance;
        index = i;
      }
    }

    if (maxDistance > toleranceSq && index > 0) {
      keep[index] = 1;
      stack.push(start, index, index, end);
    }
  }

  const simplified = ring.filter((_, i) => keep[i]);
  // 闭合环的首尾是同一个点，算顶点时要把重复的那个去掉
  const last = simplified.length - 1;
  const vertices =
    simplified.length > 1 &&
    simplified[0][0] === simplified[last][0] &&
    simplified[0][1] === simplified[last][1]
      ? last
      : simplified.length;
  // 顶点太少（少于三个）的环在 d3-geo 里会被当成"整个球面"，
  // 画出来就是一条包住整颗地球的轮廓线
  if (vertices < 3) return ring;
  // 偶尔也会把环抽成"反着绕"的形状，同样会被当成整个球面。
  // 抽稀不该改变面积，面积明显变大就说明抽坏了，这种环保留原始数据
  const areaOf = (points: number[][]) =>
    d3.geoArea({ type: "Polygon", coordinates: [points] });
  if (areaOf(simplified) > areaOf(ring) * 1.5 + 0.001) return ring;
  return simplified;
}

function simplifyFeature(feature: any, tolerance: number) {
  const geometry = feature.geometry;
  if (!geometry) return feature;
  const simplifyPolygon = (polygon: number[][][]) =>
    polygon.map((ring) => simplifyRing(ring, tolerance));
  let coordinates = geometry.coordinates;
  if (geometry.type === "Polygon") {
    coordinates = simplifyPolygon(coordinates);
  } else if (geometry.type === "MultiPolygon") {
    coordinates = coordinates.map(simplifyPolygon);
  } else {
    return feature;
  }
  return { ...feature, geometry: { ...geometry, coordinates } };
}

const GlobeComponent = (props: GlobeProps) => {
  let mapContainer: HTMLDivElement | undefined;

  // 去过的国家（以后去过国外再加进来，比如 "France"）
  const visitedCountries: string[] = [];
  // 去过的省份，写简称即可（"省/市/自治区/特别行政区"后缀会自动忽略）
  const visitedProvinces = ["江苏", "浙江", "河北", "陕西", "青海", "上海", "西藏", "重庆", "湖北", "湖南", "辽宁"];

  const normalizeName = (name: string) =>
    name.replace(/(省|市|自治区|特别行政区)$/, "");

  onMount(() => {
    if (!mapContainer) return;

    // 抽稀容差（度），0.05° 在地球尺寸下不到 0.1px
    const TOLERANCE = 0.05;
    const sensitivity = 75;
    const zoom = props.scale ?? 1;
    const maxSize = props.maxSize ?? 500;
    const fit = props.fit ?? "contain";

    // 可用空间：跟着容器走，容器多大地球就多大
    const measure = () => ({
      width: mapContainer?.clientWidth || window.innerWidth,
      height: mapContainer?.clientHeight || window.innerHeight,
    });

    const radiusFor = (width: number, height: number) => {
      const base =
        fit === "cover" ? maxSize / 2 : Math.min(width, height, maxSize) / 2;
      return base * zoom;
    };

    // 画布和地球中心的位置：
    // contain 模式画布就是容器大小，地球摆在正中间；
    // cover 模式画布按地球基准直径（maxSize）铺，容器把它裁出一块，
    // 露出的是地球顶部那圈浅色极地，首页卡片压在上面的黑字才看得清
    const stageFor = (width: number, height: number) => {
      if (fit === "cover") {
        return {
          svgWidth: width,
          svgHeight: maxSize,
          cx: width / 2,
          cy: maxSize / 2,
        };
      }
      return {
        svgWidth: width,
        svgHeight: height,
        cx: width / 2,
        cy: height / 2,
      };
    };

    let size = measure();
    let stage = stageFor(size.width, size.height);

    let projection = d3
      .geoOrthographic()
      .scale(radiusFor(size.width, size.height))
      .center([0, 0])
      .rotate([-100, -35])
      .translate([stage.cx, stage.cy]);

    let pathGenerator = d3.geoPath().projection(projection);

    let svg = d3
      .select(mapContainer)
      .append("svg")
      .attr("width", stage.svgWidth)
      .attr("height", stage.svgHeight);

    const sphere = svg
      .append("circle")
      .style("fill", "var(--globe-ocean)")
      .style("stroke", "var(--globe-stroke)")
      .attr("stroke-width", "0.2")
      .attr("cx", stage.cx)
      .attr("cy", stage.cy)
      .attr("r", projection.scale());

    let map = svg.append("g");

    const redraw = () => {
      svg.selectAll("path").attr("d", (d: any) => pathGenerator(d as any));
    };

    // 重新排版：容器尺寸变了（浏览器缩放、拖窗口、手机双指缩放）就重算，
    // 地球跟着重新居中并重新放大
    const relayout = () => {
      const next = measure();
      if (next.width === size.width && next.height === size.height) return;
      size = next;
      stage = stageFor(size.width, size.height);
      projection
        .scale(radiusFor(size.width, size.height))
        .translate([stage.cx, stage.cy]);
      svg.attr("width", stage.svgWidth).attr("height", stage.svgHeight);
      sphere
        .attr("cx", stage.cx)
        .attr("cy", stage.cy)
        .attr("r", projection.scale());
      redraw();
    };

    // 世界各国（中国不画，下面用省份边界的详细版代替，避免两层国界线重叠）
    // 国家之间没有单独交互需求，合并成一条 path，减少 DOM 变更和绘制批次
    const countryFeatures = (worldData.features as any[])
      .filter((f) => f.properties.name !== "China")
      .map((f) => simplifyFeature(f, TOLERANCE));

    const countriesGroup = map.append("g").attr("class", "countries");
    const countryGroups = [
      {
        features: countryFeatures.filter(
          (f) => !visitedCountries.includes(f.properties.name),
        ),
        fill: "var(--globe-land)",
      },
      {
        features: countryFeatures.filter((f) =>
          visitedCountries.includes(f.properties.name),
        ),
        fill: "var(--globe-visited)",
      },
    ];
    for (const group of countryGroups) {
      if (!group.features.length) continue;
      countriesGroup
        .append("path")
        .datum({ type: "FeatureCollection", features: group.features })
        // 陆地颜色走主题变量：深色下是白底深卡，浅色下要反过来，
        // 不然白底压白底，地图会整个糊掉看不见
        .style("fill", group.fill)
        .style("stroke", "var(--globe-stroke)")
        .style("stroke-width", 0.3)
        .style("opacity", 0.8);
    }

    // 中国省份：去过的标红，其余白色并画出省界（保留每省一个 path，鼠标悬停还能显示省名）
    const provinces = (chinaData.features as any[])
      .filter((f) => f.properties.name)
      .map((f) => simplifyFeature(f, TOLERANCE));
    map
      .append("g")
      .attr("class", "provinces")
      .selectAll("path")
      .data(provinces)
      .enter()
      .append("path")
      .style("fill", (d: { properties: { name: string } }) =>
        visitedProvinces.includes(normalizeName(d.properties.name))
          ? "var(--globe-visited)"
          : "var(--globe-land)",
      )
      .style("stroke", "var(--globe-stroke-soft)")
      .style("stroke-width", 0.4)
      .style("opacity", 0.8)
      .append("title")
      .text((d: { properties: { name: string } }) => d.properties.name);

    // 南海诸岛十段线
    const boundaryLines = (chinaData.features as any[]).filter(
      (f) => !f.properties.name,
    );
    if (boundaryLines.length) {
      map
        .append("g")
        .append("path")
        .datum({ type: "FeatureCollection", features: boundaryLines })
        .style("fill", "none")
        .style("stroke", "var(--globe-stroke-soft)")
        .style("stroke-width", 0.6)
        .style("opacity", 0.8);
    }

    // 自动旋转，拖拽时暂停、松手 3 秒后恢复
    const tick = () => {
      // 页面切到后台就别再烧 CPU 了
      if (document.hidden) return;
      const rotate = projection.rotate();
      const k = sensitivity / projection.scale();
      projection.rotate([rotate[0] - 1 * k, rotate[1]]);
      redraw();
    };
    let rotationTimer = d3.timer(tick, 200);

    svg
      .style("cursor", "grab")
      .call(
        d3
          .drag()
          .on("start", () => {
            rotationTimer.stop();
            svg.style("cursor", "grabbing");
          })
          .on("end", () => {
            rotationTimer = d3.timer(tick, 3000);
            svg.style("cursor", "grab");
          })
          .on("drag", (event: any) => {
            const k = sensitivity / projection.scale();
            const [lon, lat] = projection.rotate();
            projection.rotate([
              lon + event.dx * k,
              Math.max(-90, Math.min(90, lat - event.dy * k)),
              0,
            ]);
            redraw();
          }),
      );

    // 尺寸变化就重新排版：浏览器缩放（Ctrl +/-）会改变可视区，
    // 地球得跟着重新居中并重新放大
    const observer = new ResizeObserver(() => relayout());
    observer.observe(mapContainer);
    window.addEventListener("resize", relayout);
    window.visualViewport?.addEventListener("resize", relayout);

    onCleanup(() => {
      observer.disconnect();
      window.removeEventListener("resize", relayout);
      window.visualViewport?.removeEventListener("resize", relayout);
      rotationTimer.stop();
    });
  });

  return (
    // 外层容器决定占多大空间（travel 页给 min-h-screen 撑满可视区，
    // 首页卡片则用 h-full 撑满卡片），里面的画布绝对定位铺满它
    <div
      class={`relative w-full h-full overflow-hidden ${props.class ?? ""}`}
    >
      <div class="absolute inset-0" ref={mapContainer}></div>
    </div>
  );
};

export default GlobeComponent;
