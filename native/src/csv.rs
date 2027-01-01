use anyhow::{Context, Result, bail};
use serde_json::{Map, Value};
use std::collections::HashSet;

type Row = Map<String, Value>;

pub fn run(op: &str, input: Value) -> Result<Value> {
    match op {
        "csv.parse" => parse(input["text"].as_str().context("expected text string")?),
        "csv.export" => {
            let tables = input["tables"]
                .as_object()
                .context("expected tables object")?;
            let mut out = Row::new();
            for (name, table) in tables {
                let rows = table
                    .as_array()
                    .with_context(|| format!("{name}: expected array"))?;
                out.insert(name.clone(), Value::String(export(rows)?));
            }
            Ok(Value::Object(out))
        }
        _ => bail!("unknown CSV operation {op}"),
    }
}

fn trim(s: &str) -> &str {
    s.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
}

// Preserve both quote handling passes of the original importer. Split lazily
// so empty lines and surplus fields do not allocate large vectors.
fn split(s: &str, lines: bool) -> impl Iterator<Item = String> + Clone + '_ {
    let mut source = Some(s.chars().peekable());
    std::iter::from_fn(move || next_part(&mut source, lines))
}

fn next_part(
    source: &mut Option<std::iter::Peekable<std::str::Chars<'_>>>,
    lines: bool,
) -> Option<String> {
    let chars = source.as_mut()?;
    let mut part = String::new();
    let mut quoted = false;
    while let Some(c) = chars.next() {
        if c == '"' {
            if quoted && chars.next_if_eq(&'"').is_some() {
                part.push('"');
            } else {
                quoted = !quoted;
                if lines {
                    part.push(c);
                }
            }
        } else if !quoted && matches!((lines, c), (true, '\r' | '\n') | (false, ',')) {
            if c == '\r' {
                chars.next_if_eq(&'\n');
            }
            return Some(part);
        } else {
            part.push(c);
        }
    }
    *source = None;
    Some(part)
}

// JavaScript enumerates array-index keys first, in numeric order.
fn index(k: &str) -> u32 {
    if k.starts_with('+') || (k.starts_with('0') && k.len() > 1) {
        return u32::MAX;
    }
    k.parse().unwrap_or(u32::MAX)
}

const MAX_INPUT: usize = 5 * 1024 * 1024;
const MAX_COLUMNS: usize = 4096;
const OUTPUT_BUDGET: usize = 128 * 1024 * 1024;

fn parse(text: &str) -> Result<Value> {
    anyhow::ensure!(text.len() <= MAX_INPUT, "CSV exceeds 5 MiB");
    let mut lines = split(text, true).filter(|s| !trim(s).is_empty());
    let Some(header) = lines.next() else {
        return Ok(Value::Array(vec![]));
    };
    let count = lines.clone().count();
    if count == 0 {
        return Ok(Value::Array(vec![]));
    }
    let names: Vec<_> = split(trim(&header), false).take(MAX_COLUMNS + 1).collect();
    anyhow::ensure!(names.len() <= MAX_COLUMNS, "too many CSV columns");
    // Estimate row and map storage, including repeated keys and missing cells.
    let cost = 128 + names.iter().map(|k| 128 + trim(k).len()).sum::<usize>();
    anyhow::ensure!(
        count <= OUTPUT_BUDGET / cost,
        "CSV records exceed memory budget"
    );
    let mut keys: Vec<_> = names.iter().map(|s| trim(s)).enumerate().collect();
    keys.sort_by_key(|&(_, k)| index(k));
    let mut rows = Vec::with_capacity(count);
    for line in lines {
        let mut fields: Vec<_> = split(trim(&line), false).take(names.len()).collect();
        let mut row = Row::with_capacity(names.len());
        for &(i, key) in &keys {
            if key != "__proto__" {
                let s = fields.get_mut(i).map(std::mem::take).unwrap_or_default();
                row.insert(key.into(), Value::String(s));
            }
        }
        rows.push(Value::Object(row));
    }
    Ok(Value::Array(rows))
}

fn keys(row: &Row) -> Vec<&str> {
    let mut names: Vec<_> = row.keys().map(String::as_str).collect();
    names.sort_by_key(|k| index(k));
    names
}

// Match JS decimal/scientific cutoffs, including inside JSON cells.
fn literal(v: &Value) -> String {
    match v {
        Value::Number(n) => {
            let f = n.as_f64().unwrap();
            if f == 0.0 {
                return "0".into();
            }
            let s = Value::from(f).to_string();
            let Some((mantissa, exp)) = s.split_once('e') else {
                return s.strip_suffix(".0").unwrap_or(&s).into();
            };
            let exp: i32 = exp.parse().unwrap();
            if !(-6..21).contains(&exp) {
                return format!("{mantissa}e{exp:+}");
            }
            let sign = if f < 0.0 { "-" } else { "" };
            let digits = mantissa.trim_start_matches('-').replace('.', "");
            if exp < 0 {
                let zeros = "0".repeat((-exp - 1) as usize);
                return format!("{sign}0.{zeros}{digits}");
            }
            let width = exp as usize + 1;
            if width >= digits.len() {
                format!("{sign}{digits:0<width$}")
            } else {
                format!("{sign}{}.{}", &digits[..width], &digits[width..])
            }
        }
        Value::Array(a) => format!("[{}]", a.iter().map(literal).collect::<Vec<_>>().join(",")),
        Value::Object(o) => {
            let pairs = keys(o)
                .into_iter()
                .map(|k| format!("{}:{}", Value::from(k), literal(&o[k])))
                .collect::<Vec<_>>();
            format!("{{{}}}", pairs.join(","))
        }
        _ => v.to_string(),
    }
}

fn cell(v: Option<&Value>) -> String {
    let s = match v {
        None | Some(Value::Null) => return String::new(),
        Some(Value::String(s)) if s.starts_with(['=', '+', '-', '@', '\t', '\r']) => {
            format!("'{s}")
        }
        Some(Value::String(s)) => s.clone(),
        Some(v) => literal(v),
    };
    if s.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s
    }
}

fn export(rows: &[Value]) -> Result<String> {
    let mut seen = HashSet::new();
    let mut names = Vec::new();
    for row in rows {
        for k in keys(row.as_object().context("expected row object")?) {
            if seen.insert(k) {
                names.push(k);
            }
        }
    }
    let mut out = names.join(",");
    out.push_str("\r\n");
    for row in rows {
        for (i, k) in names.iter().enumerate() {
            if i != 0 {
                out.push(',');
            }
            out.push_str(&cell(row.get(*k)));
        }
        out.push_str("\r\n");
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn import() -> Result<()> {
        let text = "\u{feff} a ,b\r\n\"x,y\r\nz\",2\n \n\"say \"\"hi\"\" now\"";
        assert_eq!(
            run("csv.parse", json!({ "text": text }))?,
            json!([{"a":"x,y\r\nz","b":"2"},{"a":"say hi now","b":""}])
        );
        assert_eq!(parse("a,a\r1,2,3")?, json!([{"a":"2"}]));
        assert_eq!(parse("a\n")?, json!([]));
        Ok(())
    }

    #[test]
    fn limits() -> Result<()> {
        assert_eq!(parse(&"\n".repeat(MAX_INPUT))?, json!([]));
        assert!(parse(&"x".repeat(MAX_INPUT + 1)).is_err());
        assert!(parse(&format!("{}\nx", ",".repeat(MAX_COLUMNS))).is_err());
        assert!(parse(&format!("{}\n{}", ",".repeat(4000), "x\n".repeat(500))).is_err());
        assert!(parse(&format!("{}\n{}", "k".repeat(65536), "x\n".repeat(3000))).is_err());
        let extra = ",".repeat(MAX_INPUT - 3);
        assert_eq!(parse(&format!("a\nx{extra}"))?, json!([{"a":"x"}]));
        Ok(())
    }

    #[test]
    fn large_history() -> Result<()> {
        let header = "Series Name,Season Number,Episode Number\n";
        let line = "\"Example, Show\",12,34\r\n";
        let n = (MAX_INPUT - header.len()) / line.len();
        let rows = parse(&format!("{header}{}", line.repeat(n)))?;
        assert_eq!(rows.as_array().unwrap().len(), n);
        assert_eq!(rows[n - 1]["Series Name"], "Example, Show");
        Ok(())
    }

    #[test]
    fn output() -> Result<()> {
        let input = json!({"tables":{"t":[{"z":"=1","a":-3},{"b":"x,\"y\"\n"}],"e":[]}});
        assert_eq!(
            run("csv.export", input)?,
            json!({
                "t":"z,a,b\r\n'=1,-3,\r\n,,\"x,\"\"y\"\"\n\"\r\n", "e":"\r\n"
            })
        );
        Ok(())
    }
}
