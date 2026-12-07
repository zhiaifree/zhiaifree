import { onCleanup, onMount } from "solid-js";
import * as d3 from "d3";
import worldData from "../lib/world.json";
import chinaData from "../lib/china.json";

interface GlobeProps {
  /** 地球缩放倍数，1 = 撑满可用空间 */
  scale?: number;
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

    // 地球最大高度（CSS px）：桌面端沿用原来的 500，
    // 浏览器放大后可视区变矮，就按可视高度收一收
    const MAX_HEIGHT = 500;
    const sensitivity = 75;
    // 额外缩放倍数，1 = 撑满可用空间
    const zoom = props.scale ?? 1;

    // 当前布局尺寸：尺寸没变就不重画，
    // 否则 ResizeObserver 会被自己的重排反复触发
    let layoutWidth = 0;
    let layoutHeight = 0;

    // 可用空间：宽度取容器实际宽度（跟着页面宽度走），
    // 高度取可视高度，两者取小的那个作为地球直径，保证地球完整可见
    const measure = () => {
      const width = mapContainer?.clientWidth || window.innerWidth;
      const height = Math.min(MAX_HEIGHT, window.innerHeight);
      return { width, height };
    };

    let size = measure();
    layoutWidth = size.width;
    layoutHeight = size.height;

    let projection = d3
      .geoOrthographic()
      .scale((Math.min(size.width, size.height) / 2) * zoom)
      .center([0, 0])
      .rotate([-100, -35])
      .translate([size.width / 2, size.height / 2]);

    let pathGenerator = d3.geoPath().projection(projection);

    let svg = d3
      .select(mapContainer)
      .append("svg")
      .attr("width", size.width)
      .attr("height", size.height);

    const sphere = svg
      .append("circle")
      .style("fill", "var(--globe-ocean)")
      .style("stroke", "var(--globe-stroke)")
      .attr("stroke-width", "0.2")
      .attr("cx", size.width / 2)
      .attr("cy", size.height / 2)
      .attr("r", projection.scale());

    let map = svg.append("g");

    const redraw = () => {
      svg.selectAll("path").attr("d", (d: any) => pathGenerator(d as any));
    };

    // 重新排版：地球重新居中，并按新的可用空间重新放大
    const relayout = () => {
      const next = measure();
      if (next.width === layoutWidth && next.height === layoutHeight) return;
      layoutWidth = next.width;
      layoutHeight = next.height;
      size = next;
      projection
        .scale((Math.min(size.width, size.height) / 2) * zoom)
        .translate([size.width / 2, size.height / 2]);
      svg.attr("width", size.width).attr("height", size.height);
      sphere
        .attr("cx", size.width / 2)
        .attr("cy", size.height / 2)
        .attr("r", projection.scale());
      redraw();
    };

    // 世界各国（中国不画，下面用省份边界的详细版代替，避免两层国界线重叠）
    map
      .append("g")
      .attr("class", "countries")
      .selectAll("path")
      .data(
        (worldData.features as any[]).filter(
          (f) => f.properties.name !== "China",
        ),
      )
      .enter()
      .append("path")
      .attr("d", (d: any) => pathGenerator(d as any))
      // 陆地颜色走主题变量：深色下是白底深卡，浅色下要反过来，
      // 不然白底压白底，地图会整个糊掉看不见
      .style("fill", (d: { properties: { name: string } }) =>
        visitedCountries.includes(d.properties.name)
          ? "var(--globe-visited)"
          : "var(--globe-land)",
      )
      .style("stroke", "var(--globe-stroke)")
      .style("stroke-width", 0.3)
      .style("opacity", 0.8);

    // 中国省份：去过的标红，其余白色并画出省界
    const provinces = (chinaData.features as any[]).filter(
      (f) => f.properties.name,
    );
    map
      .append("g")
      .attr("class", "provinces")
      .selectAll("path")
      .data(provinces)
      .enter()
      .append("path")
      .attr("d", (d: any) => pathGenerator(d))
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
    map
      .append("g")
      .selectAll("path")
      .data(boundaryLines)
      .enter()
      .append("path")
      .attr("d", (d: any) => pathGenerator(d))
      .style("fill", "none")
      .style("stroke", "var(--globe-stroke-soft)")
      .style("stroke-width", 0.6)
      .style("opacity", 0.8);

    // 自动旋转，拖拽时暂停、松手 3 秒后恢复
    const tick = () => {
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

    // 浏览器缩放（Ctrl +/-）、拖窗口、手机双指缩放都会改变可视区，
    // 地球得跟着重新居中并重新放大，否则会被挤到一边还带出横向滚动条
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
    // min-h-screen：窄屏时 body 不是 h-screen，
    // 靠它让地球在可视区里上下居中
    <div class="flex flex-col text-white justify-center items-center w-full h-full min-h-screen">
      <div class="w-full" ref={mapContainer}></div>
    </div>
  );
};

export default GlobeComponent;
