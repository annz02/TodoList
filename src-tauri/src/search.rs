use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Duration;

const MAX_WEBPAGE_BYTES: usize = 2 * 1024 * 1024; // 2 MB cap against OOM
const MAX_REDIRECT_HOPS: usize = 5;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SearchResult {
    pub title: String,
    pub snippet: String,
    pub link: String,
    pub source: String,
}

#[derive(Deserialize, Debug, Default)]
pub struct SearchOptions {
    pub engine: Option<String>,
    pub api_key: Option<String>,
}

fn shared_search_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .map_err(|e| format!("初始化 HTTP 客户端失败: {}", e))
        })
        .as_ref()
        .map_err(Clone::clone)
}

fn shared_webpage_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|e| format!("初始化网页抓取客户端失败: {}", e))
        })
        .as_ref()
        .map_err(Clone::clone)
}

fn shared_ai_client(allow_insecure_tls: bool) -> Result<&'static reqwest::Client, String> {
    if allow_insecure_tls {
        static INSECURE_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
        INSECURE_CLIENT
            .get_or_init(|| {
                reqwest::Client::builder()
                    .timeout(Duration::from_secs(90))
                    .danger_accept_invalid_certs(true)
                    .build()
                    .map_err(|e| format!("无法创建网络请求客户端: {}", e))
            })
            .as_ref()
            .map_err(Clone::clone)
    } else {
        static SECURE_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
        SECURE_CLIENT
            .get_or_init(|| {
                reqwest::Client::builder()
                    .timeout(Duration::from_secs(90))
                    .build()
                    .map_err(|e| format!("无法创建网络请求客户端: {}", e))
            })
            .as_ref()
            .map_err(Clone::clone)
    }
}

fn decode_numeric_entities(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(idx) = rest.find("&#") {
        result.push_str(&rest[..idx]);
        let after = &rest[idx + 2..];
        if let Some(semi) = after.find(';') {
            let token = &after[..semi];
            let parsed = if let Some(hex) = token.strip_prefix('x').or_else(|| token.strip_prefix('X')) {
                u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
            } else {
                token.parse::<u32>().ok().and_then(char::from_u32)
            };
            if let Some(ch) = parsed {
                result.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        result.push_str("&#");
        rest = after;
    }
    result.push_str(rest);
    result
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for c in input.chars() {
        if c == '<' {
            in_tag = true;
        } else if c == '>' {
            in_tag = false;
            out.push(' ');
        } else if !in_tag {
            out.push(c);
        }
    }
    let named = out
        .replace("&nbsp;", " ")
        .replace("&ensp;", " ")
        .replace("&emsp;", " ")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
    decode_numeric_entities(&named)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_block_tag_ci(html: &str, tag: &str) -> String {
    let mut clean = html.to_string();
    let open_needle = format!("<{}", tag);
    let close_needle = format!("</{}>", tag);
    loop {
        let lower = clean.to_ascii_lowercase();
        let Some(start) = lower.find(&open_needle) else {
            break;
        };
        if let Some(rel_end) = lower[start..].find(&close_needle) {
            let end = start + rel_end + close_needle.len();
            if clean.is_char_boundary(start) && clean.is_char_boundary(end) {
                clean.replace_range(start..end, " ");
            } else {
                break;
            }
        } else {
            break;
        }
    }
    clean
}

fn extract_tag_content(html: &str, tag: &str) -> Option<String> {
    let open_tag = format!("<{}", tag);
    let close_tag = format!("</{}>", tag);
    let start_pos = html.find(&open_tag)?;
    let tag_end = html[start_pos..].find('>')? + start_pos + 1;
    let end_pos = html[tag_end..].find(&close_tag)? + tag_end;
    Some(html[tag_end..end_pos].to_string())
}

fn extract_href(html: &str) -> Option<String> {
    let href_needle = "href=\"";
    let start_pos = html.find(href_needle)? + href_needle.len();
    let end_pos = html[start_pos..].find('"')? + start_pos;
    let link = &html[start_pos..end_pos];
    if link.starts_with("http://") || link.starts_with("https://") {
        Some(link.to_string())
    } else {
        None
    }
}

// ----------------------------------------------------
// 1. Weather Sniffer (wttr.in)
// ----------------------------------------------------
const CITIES: &[&str] = &[
    "北京", "上海", "广州", "深圳", "济南", "青岛", "杭州", "南京", "成都", "武汉",
    "重庆", "西安", "天津", "苏州", "长沙", "郑州", "沈阳", "大连", "厦门", "福州",
    "宁波", "昆明", "哈尔滨", "长春", "合肥", "南昌", "贵阳", "太原", "石家庄", "南宁",
    "海口", "乌鲁木齐", "兰州", "呼和浩特", "银川", "西宁", "拉萨", "东莞", "佛山", "无锡",
    "烟台", "潍坊", "临沂", "淄博", "威海", "泰安", "德州", "聊城", "日照", "滨州",
    "菏泽", "枣庄", "温州", "常州", "绍兴", "泉州", "南通", "嘉兴", "金华", "珠海",
    "中山", "保定", "邯郸", "洛阳", "唐山", "徐州", "三亚", "香港", "澳门", "台北"
];

fn detect_city(query: &str) -> Option<&'static str> {
    for city in CITIES {
        if query.contains(city) {
            return Some(city);
        }
    }
    None
}

async fn fetch_weather(client: &reqwest::Client, city: &str) -> Option<SearchResult> {
    let url = format!("https://wttr.in/{}?format=j1&lang=zh", city);
    let resp = client
        .get(&url)
        .header("User-Agent", "Mozilla/5.0")
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .ok()?;

    if !resp.status().is_success() {
        return None;
    }

    let json: serde_json::Value = resp.json().await.ok()?;
    let cur = json.get("current_condition")?.get(0)?;
    let temp_c = cur.get("temp_C")?.as_str()?;
    let humidity = cur.get("humidity")?.as_str().unwrap_or("--");
    let wind_speed = cur.get("windspeedKmph")?.as_str().unwrap_or("--");
    let wind_dir = cur.get("winddir16Point")?.as_str().unwrap_or("");

    let desc = cur
        .get("lang_zh")
        .and_then(|v| v.get(0))
        .and_then(|v| v.get("value"))
        .and_then(|v| v.as_str())
        .or_else(|| {
            cur.get("weatherDesc")
                .and_then(|v| v.get(0))
                .and_then(|v| v.get("value"))
                .and_then(|v| v.as_str())
        })
        .unwrap_or("晴");

    let today_w = json.get("weather").and_then(|v| v.get(0));
    let max_temp = today_w
        .and_then(|w| w.get("maxtempC"))
        .and_then(|v| v.as_str())
        .unwrap_or(temp_c);
    let min_temp = today_w
        .and_then(|w| w.get("mintempC"))
        .and_then(|v| v.as_str())
        .unwrap_or(temp_c);
    let astronomy = today_w.and_then(|w| w.get("astronomy")).and_then(|v| v.get(0));
    let sunrise = astronomy
        .and_then(|a| a.get("sunrise"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let sunset = astronomy
        .and_then(|a| a.get("sunset"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let mut snippet = format!(
        "【{}实时天气】：当前气温 {}℃，天气状况：{}，今日气温范围 {}℃ ~ {}℃，相对湿度 {}%，风速 {} km/h（{}）。",
        city, temp_c, desc, min_temp, max_temp, humidity, wind_speed, wind_dir
    );
    if !sunrise.is_empty() && !sunset.is_empty() {
        snippet.push_str(&format!(" 今日日出 {}，日落 {}。", sunrise, sunset));
    }

    Some(SearchResult {
        title: format!("{}实时天气与今日预报", city),
        snippet,
        link: format!("https://wttr.in/{}", city),
        source: "实时气象".to_string(),
    })
}

// ----------------------------------------------------
// 2. Stock / Finance Sniffer (A-share Realtime Quotes)
// ----------------------------------------------------
fn detect_stock_code(query: &str) -> Option<(&'static str, String)> {
    let chars: Vec<char> = query.chars().collect();
    let len = chars.len();
    for i in 0..len {
        if chars[i].is_ascii_digit() {
            let mut end = i;
            while end < len && chars[end].is_ascii_digit() {
                end += 1;
            }
            if end - i == 6 {
                let code: String = chars[i..end].iter().collect();
                let prefix = if code.starts_with("60")
                    || code.starts_with("688")
                    || code.starts_with("689")
                    || code.starts_with("900")
                {
                    "sh"
                } else if code.starts_with("00") || code.starts_with("30") || code.starts_with("20") {
                    "sz"
                } else if code.starts_with("8") || code.starts_with("4") || code.starts_with("92") {
                    "bj"
                } else {
                    ""
                };
                if !prefix.is_empty() {
                    return Some((prefix, code));
                }
            }
        }
    }
    None
}

async fn fetch_stock_quote(client: &reqwest::Client, prefix: &str, code: &str) -> Option<SearchResult> {
    let url = format!("https://qt.gtimg.cn/q={}{}", prefix, code);
    let resp = client
        .get(&url)
        .header("User-Agent", "Mozilla/5.0")
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .ok()?;

    if !resp.status().is_success() {
        return None;
    }

    let bytes = resp.bytes().await.ok()?;
    let (decoded, _, _) = encoding_rs::GBK.decode(&bytes);
    let text = decoded.to_string();

    let start_idx = text.find('"')? + 1;
    let end_idx = text.rfind('"')?;
    if end_idx <= start_idx {
        return None;
    }
    let data_str = &text[start_idx..end_idx];
    let parts: Vec<&str> = data_str.split('~').collect();
    if parts.len() < 40 {
        return None;
    }

    let name = parts.get(1)?.trim();
    if name.is_empty() {
        return None;
    }
    let cur_price = parts.get(3)?.trim();
    let prev_close = parts.get(4)?.trim();
    let open_price = parts.get(5)?.trim();
    let change_amt = parts.get(31)?.trim();
    let change_pct = parts.get(32)?.trim();
    let high = parts.get(33)?.trim();
    let low = parts.get(34)?.trim();
    let amount_w = parts.get(37)?.trim();
    let turnover = parts.get(38).unwrap_or(&"--").trim();
    let pe = parts.get(39).unwrap_or(&"--").trim();
    let market_cap = parts.get(45).unwrap_or(&"--").trim();

    let sign = if change_amt.starts_with('-') { "" } else { "+" };
    let snippet = format!(
        "【{} ({}) 实时盘面】：最新价 {}元，今日涨跌幅 {}{}% ({}{}元)，今开 {}元，昨收 {}元，最高 {}元，最低 {}元，成交额 {}万元，换手率 {}%，市盈率(PE) {}，总市值 {}亿元。",
        name, code, cur_price, sign, change_pct, sign, change_amt, open_price, prev_close, high, low, amount_w, turnover, pe, market_cap
    );

    Some(SearchResult {
        title: format!("【{} ({})】A股最新实时行情报价", name, code),
        snippet,
        link: format!("https://gu.qq.com/{}{}", prefix, code),
        source: "实时证券行情".to_string(),
    })
}

// ----------------------------------------------------
// 3. Search Engine Providers
// ----------------------------------------------------
async fn search_bing(client: &reqwest::Client, query: &str) -> Result<Vec<SearchResult>, String> {
    let resp = client
        .get("https://cn.bing.com/search")
        .query(&[("q", query), ("setlang", "zh-hans")])
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36")
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("Bing 请求超时或失败: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Bing 返回状态异常: HTTP {}", resp.status()));
    }

    let html = resp.text().await.map_err(|e| format!("读取内容失败: {}", e))?;
    let mut results = Vec::new();

    let blocks: Vec<&str> = html.split("<li class=\"b_algo\"").collect();
    for block in blocks.iter().skip(1).take(5) {
        if let Some(end_idx) = block.find("</li>") {
            let item = &block[..end_idx];
            let title_raw = extract_tag_content(item, "h2");
            let link = extract_href(item);
            let snippet_raw = extract_tag_content(item, "p");

            if let (Some(title_html), Some(link_url)) = (title_raw, link) {
                let clean_title = strip_html_tags(&title_html);
                let clean_snippet = snippet_raw.map(|s| strip_html_tags(&s)).unwrap_or_default();
                if !clean_title.is_empty() {
                    results.push(SearchResult {
                        title: clean_title,
                        snippet: clean_snippet,
                        link: link_url,
                        source: "Bing 搜索".to_string(),
                    });
                }
            }
        }
    }

    Ok(results)
}

async fn search_tavily(client: &reqwest::Client, query: &str, api_key: &str) -> Result<Vec<SearchResult>, String> {
    let payload = serde_json::json!({
        "api_key": api_key,
        "query": query,
        "search_depth": "basic",
        "include_answer": false,
        "max_results": 5
    });

    let resp = client
        .post("https://api.tavily.com/search")
        .json(&payload)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Tavily 请求失败: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Tavily HTTP 错误: {}", resp.status()));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| format!("解析 Tavily 失败: {}", e))?;
    let mut list = Vec::new();
    if let Some(items) = json.get("results").and_then(|v| v.as_array()) {
        for item in items {
            let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let snippet = item.get("content").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let link = item.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if !title.is_empty() && !link.is_empty() {
                list.push(SearchResult {
                    title,
                    snippet,
                    link,
                    source: "Tavily".to_string(),
                });
            }
        }
    }
    Ok(list)
}

async fn search_bocha(client: &reqwest::Client, query: &str, api_key: &str) -> Result<Vec<SearchResult>, String> {
    let payload = serde_json::json!({
        "query": query,
        "freshness": "noLimit",
        "summary": true,
        "count": 5
    });

    let resp = client
        .post("https://api.bochaai.com/v1/web-search")
        .header("Authorization", format!("Bearer {}", api_key.trim()))
        .json(&payload)
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("博查请求失败: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("博查 HTTP 错误: {}", resp.status()));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| format!("解析博查返回失败: {}", e))?;
    let mut list = Vec::new();
    if let Some(items) = json
        .get("data")
        .and_then(|d| d.get("webPages"))
        .and_then(|w| w.get("value"))
        .and_then(|v| v.as_array())
    {
        for item in items {
            let title = item.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let snippet = item
                .get("summary")
                .and_then(|v| v.as_str())
                .or_else(|| item.get("snippet").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            let link = item.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if !title.is_empty() && !link.is_empty() {
                list.push(SearchResult {
                    title,
                    snippet,
                    link,
                    source: "博查 AI 搜索".to_string(),
                });
            }
        }
    }
    Ok(list)
}

// ----------------------------------------------------
// 4. Main Entry Point: web_search
// ----------------------------------------------------
#[tauri::command]
pub async fn web_search(query: String, options: Option<SearchOptions>) -> Result<Vec<SearchResult>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    let client = shared_search_client()?;
    let opts = options.unwrap_or_default();
    let mut results = Vec::new();

    // 1. Specialized Domain Sniffing: A-share stock realtime quote
    let is_stock_query = trimmed.contains("股票")
        || trimmed.contains("股价")
        || trimmed.contains("行情")
        || trimmed.contains("市值");
    if let Some((prefix, code)) = detect_stock_code(trimmed) {
        if is_stock_query || trimmed.chars().all(|c| c.is_ascii_digit() || c.is_whitespace()) {
            if let Some(stock_res) = fetch_stock_quote(client, prefix, &code).await {
                results.push(stock_res);
            }
        }
    }

    // 2. Specialized Domain Sniffing: Weather
    let is_weather_query = trimmed.contains("天气")
        || trimmed.contains("气温")
        || trimmed.contains("温度")
        || trimmed.contains("下雨")
        || trimmed.contains("预报");
    if is_weather_query {
        if let Some(city) = detect_city(trimmed) {
            if let Some(weather_res) = fetch_weather(client, city).await {
                results.push(weather_res);
            }
        }
    }

    // 3. Search Engine Execution
    let engine = opts.engine.as_deref().unwrap_or("builtin");
    let key = opts.api_key.as_deref().unwrap_or("").trim();

    if engine == "bocha" && !key.is_empty() {
        match search_bocha(client, trimmed, key).await {
            Ok(bocha_res) if !bocha_res.is_empty() => {
                results.extend(bocha_res);
                return Ok(results);
            }
            _ => {}
        }
    } else if engine == "tavily" && !key.is_empty() {
        match search_tavily(client, trimmed, key).await {
            Ok(tavily_res) if !tavily_res.is_empty() => {
                results.extend(tavily_res);
                return Ok(results);
            }
            _ => {}
        }
    }

    // 4. Default / Fallback: Bing Search
    match search_bing(client, trimmed).await {
        Ok(bing_results) => {
            results.extend(bing_results);
        }
        Err(e) => {
            if results.is_empty() {
                return Err(e);
            }
        }
    }

    Ok(results)
}

// ----------------------------------------------------
// 5. Anti-SSRF Security Guard
// ----------------------------------------------------
fn is_public_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            !(v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.is_multicast()
                || a == 0 // 0.0.0.0/8 "this network"
                || (a == 100 && (b & 0b1100_0000) == 0b0100_0000) // CGNAT 100.64.0.0/10
                || (a == 192 && b == 0 && (c == 0 || c == 2)) // IETF / TEST-NET-1
                || (a == 198 && (b == 18 || b == 19)) // Benchmarking 198.18.0.0/15
                || (a == 198 && b == 51 && c == 100) // TEST-NET-2
                || (a == 203 && b == 0 && c == 113)) // TEST-NET-3
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_ip(std::net::IpAddr::V4(v4));
            }
            let seg0 = v6.segments()[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (seg0 & 0xfe00 == 0xfc00) // Unique local fc00::/7
                || (seg0 & 0xffc0 == 0xfe80) // Link-local fe80::/10
                || (seg0 & 0xffc0 == 0xfec0)) // Site-local fec0::/10
        }
    }
}

async fn validate_public_url(url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url).map_err(|e| format!("URL 解析失败: {}", e))?;
    if !(parsed.scheme() == "http" || parsed.scheme() == "https") {
        return Err("仅允许访问 http/https 链接".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL 缺少主机名".to_string())?
        .to_string();

    if host.eq_ignore_ascii_case("localhost") || host.to_ascii_lowercase().ends_with(".localhost") {
        return Err("不允许访问本机地址".into());
    }

    // Strip IPv6 brackets when parsing literal IP
    let clean_host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = clean_host.parse::<std::net::IpAddr>() {
        if !is_public_ip(ip) {
            return Err("不允许访问内网/本机地址".into());
        }
        return Ok(parsed);
    }

    let port = parsed.port_or_known_default().unwrap_or(443);
    let addr_port = format!("{}:{}", host, port);
    let ips = tauri::async_runtime::spawn_blocking(move || {
        use std::net::ToSocketAddrs;
        addr_port
            .to_socket_addrs()
            .map(|iter| iter.map(|sa| sa.ip()).collect::<Vec<_>>())
    })
    .await
    .map_err(|e| format!("主机解析任务失败: {}", e))?
    .map_err(|e| format!("主机解析失败: {}", e))?;

    if ips.is_empty() {
        return Err("无法解析目标主机地址".into());
    }
    for ip in ips {
        if !is_public_ip(ip) {
            return Err("目标地址包含内网/本机地址，已阻止访问".into());
        }
    }
    Ok(parsed)
}

async fn read_body_limited(mut resp: reqwest::Response, max_bytes: usize) -> Result<String, String> {
    if let Some(len) = resp.content_length() {
        if len as usize > max_bytes {
            return Err("目标网页体积过大，已取消读取".into());
        }
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取网页失败: {}", e))?
    {
        if buf.len() + chunk.len() > max_bytes {
            let remain = max_bytes.saturating_sub(buf.len());
            buf.extend_from_slice(&chunk[..remain]);
            break;
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

// ----------------------------------------------------
// 6. Deep Webpage Reader (Direct Local Fetch with SSRF Redirect Guard)
// ----------------------------------------------------
#[tauri::command]
pub async fn fetch_webpage(url: String) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }

    let client = shared_webpage_client()?;
    let mut current_url = validate_public_url(trimmed).await?;

    let mut final_resp: Option<reqwest::Response> = None;
    for _ in 0..=MAX_REDIRECT_HOPS {
        let resp = client
            .get(current_url.clone())
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36")
            .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
            .send()
            .await
            .map_err(|e| format!("请求失败: {}", e))?;

        if resp.status().is_redirection() {
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "重定向响应缺少 Location 头".to_string())?;
            let next_url = current_url
                .join(loc)
                .map_err(|e| format!("无效的重定向地址: {}", e))?;
            current_url = validate_public_url(next_url.as_str()).await?;
            continue;
        }

        final_resp = Some(resp);
        break;
    }

    let resp = final_resp.ok_or_else(|| "重定向次数过多，已停止访问".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("网页返回错误状态: HTTP {}", resp.status().as_u16()));
    }

    let html = read_body_limited(resp, MAX_WEBPAGE_BYTES).await?;

    let mut clean = html;
    for tag in &["script", "style", "noscript", "svg", "nav", "footer", "header"] {
        clean = strip_block_tag_ci(&clean, tag);
    }

    let text = strip_html_tags(&clean);
    if text.chars().count() > 3500 {
        let truncated: String = text.chars().take(3500).collect();
        Ok(format!("{}...\n(正文已截断)", truncated))
    } else {
        Ok(text)
    }
}

// ----------------------------------------------------
// 7. AI Chat HTTP Proxy (bypasses browser CORS & CSP restrictions)
// ----------------------------------------------------
#[tauri::command]
pub async fn ai_chat_proxy(
    url: String,
    api_key: String,
    body: String,
    allow_insecure_tls: Option<bool>,
) -> Result<String, String> {
    let trimmed_url = url.trim();
    let parsed = reqwest::Url::parse(trimmed_url).map_err(|e| format!("请求地址无效: {}", e))?;
    if !(parsed.scheme() == "http" || parsed.scheme() == "https") {
        return Err("AI 请求地址仅支持 http/https 协议".into());
    }

    let client = shared_ai_client(allow_insecure_tls.unwrap_or(false))?;

    let mut req = client
        .post(parsed)
        .header("Content-Type", "application/json");

    let trimmed_key = api_key.trim();
    if !trimmed_key.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", trimmed_key));
    }

    let resp = req
        .body(body)
        .send()
        .await
        .map_err(|e| format!("后端网络连接失败: {}", e))?;

    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("读取回复失败: {}", e))?;

    if !status.is_success() {
        return Err(format!("HTTP {}: {}", status.as_u16(), text));
    }

    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::{is_public_ip, strip_html_tags};
    use std::net::IpAddr;

    #[test]
    fn blocks_private_and_mapped_ips() {
        let blocked = [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "0.1.2.3",
            "::1",
            "::",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::ffff:169.254.169.254",
        ];
        for raw in blocked {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(!is_public_ip(ip), "expected {} to be blocked", raw);
        }

        let allowed = ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"];
        for raw in allowed {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(is_public_ip(ip), "expected {} to be allowed", raw);
        }
    }

    #[test]
    fn decodes_numeric_html_entities() {
        assert_eq!(strip_html_tags("<p>Hello&#32;&#x4E16;&#30028;&amp;!</p>"), "Hello 世界&!");
    }
}
