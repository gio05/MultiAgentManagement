#!/usr/bin/env python3
"""
generate-image.py — Generate images via OpenRouter or GitHub Models API and save to disk.

This script bridges the gap between AI image generation models and the
filesystem. Since opencode cannot capture binary image data from model
responses, agents call this script via bash to generate and save images.

Usage:
    python3 scripts/generate-image.py --prompt "A sunset over mountains" --output deliverables/images/sunset.png
    python3 scripts/generate-image.py --prompt "Logo design" --output logo.png --provider github
    python3 scripts/generate-image.py --prompt "Banner" --output banner.png --width 1200 --height 630 --provider openrouter

Providers:
    openrouter  — Uses OPENROUTER_API_KEY env var (default)
    github      — Uses GITHUB_TOKEN or GH_TOKEN env var (GitHub Models API via Copilot subscription)

Models that support image generation:
    OpenRouter:
        - google/gemini-2.5-flash-image      — Budget pick
        - openai/gpt-image-1                  — OpenAI image model
    GitHub Models:
        - gpt-image-1                         — OpenAI image gen (via GitHub Copilot)
        - dall-e-3                            — DALL-E 3 (via GitHub Copilot)
"""

import urllib.request
import urllib.error
import json
import base64
import sys
import os
import argparse
import re
from pathlib import Path


# ─── Provider Configuration ──────────────────────────────────────────

PROVIDERS = {
    "openrouter": {
        "url": "https://openrouter.ai/api/v1/chat/completions",
        "env_keys": ["OPENROUTER_API_KEY"],
        "default_model": "google/gemini-2.5-flash-image",
        "extra_headers": {
            "HTTP-Referer": "https://github.com/agent-teams",
            "X-Title": "Agent Teams - Image Generator",
        },
    },
    "github": {
        "url": "https://models.github.ai/inference/images/generations",
        "env_keys": ["GITHUB_TOKEN", "GH_TOKEN"],
        "default_model": "gpt-image-1",
        "extra_headers": {},
    },
}


def parse_args():
    parser = argparse.ArgumentParser(
        description="Generate an image using OpenRouter or GitHub Models API",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  %(prog)s --prompt "A golden retriever in a field" --output dog.png
  %(prog)s --prompt "Website banner" --output banner.jpg --provider github
  %(prog)s --prompt "Logo" --output logo.png --model openai/gpt-image-1 --provider openrouter
  %(prog)s --prompt "Infographic" --output info.png --provider github --model gpt-image-1
        """,
    )
    parser.add_argument(
        "--prompt", "-p", required=True, help="Text prompt describing the image to generate"
    )
    parser.add_argument(
        "--output", "-o", required=True, help="Output file path (e.g., deliverables/images/hero.png)"
    )
    parser.add_argument(
        "--provider",
        default="auto",
        choices=["openrouter", "github", "auto"],
        help="API provider: openrouter, github, or auto (tries github first, then openrouter)",
    )
    parser.add_argument(
        "--model",
        "-m",
        default=None,
        help="Model ID (default depends on provider)",
    )
    parser.add_argument("--width", "-W", type=int, default=None, help="Desired image width in pixels")
    parser.add_argument(
        "--height", "-H", type=int, default=None, help="Desired image height in pixels"
    )
    parser.add_argument(
        "--style",
        "-s",
        default=None,
        help="Style modifier appended to prompt (e.g., 'photorealistic', 'watercolor', 'flat design')",
    )
    parser.add_argument(
        "--quality",
        "-q",
        default="standard",
        choices=["standard", "hd"],
        help="Quality level (standard or hd)",
    )
    parser.add_argument("--metadata", action="store_true", help="Also write a .meta.md metadata file")
    parser.add_argument("--verbose", "-v", action="store_true", help="Print detailed output")

    return parser.parse_args()


def resolve_provider(requested):
    """Resolve 'auto' provider to a concrete one based on available env vars."""
    if requested != "auto":
        return requested

    # Try github first (Copilot subscription = free)
    for key in PROVIDERS["github"]["env_keys"]:
        if os.environ.get(key):
            return "github"

    # Fall back to openrouter
    for key in PROVIDERS["openrouter"]["env_keys"]:
        if os.environ.get(key):
            return "openrouter"

    # Neither available — will error later with helpful message
    return "github"


def get_api_key(provider):
    """Get the API key for the chosen provider."""
    config = PROVIDERS[provider]
    for key in config["env_keys"]:
        val = os.environ.get(key)
        if val:
            return val

    key_names = " or ".join(config["env_keys"])
    print(f"ERROR: No API key found. Set {key_names} environment variable.", file=sys.stderr)
    if provider == "github":
        print("  For GitHub Copilot: export GITHUB_TOKEN=$(gh auth token)", file=sys.stderr)
    elif provider == "openrouter":
        print("  For OpenRouter: export OPENROUTER_API_KEY=your-key-here", file=sys.stderr)
    sys.exit(1)


def build_prompt(args):
    """Build the full generation prompt with optional modifiers."""
    prompt = args.prompt

    if args.style:
        prompt += f". Style: {args.style}"

    if args.width and args.height:
        prompt += f". Image dimensions: {args.width}x{args.height} pixels"

    prompt += ". Generate this as an image."

    return prompt


def call_github_models(prompt, model, api_key, args, verbose=False):
    """Call GitHub Models API (OpenAI-compatible images/generations endpoint)."""
    config = PROVIDERS["github"]
    url = config["url"]

    payload_dict = {
        "model": model,
        "prompt": prompt,
        "n": 1,
    }
    if args.quality:
        payload_dict["quality"] = args.quality
    if args.width and args.height:
        payload_dict["size"] = f"{args.width}x{args.height}"

    payload = json.dumps(payload_dict).encode("utf-8")

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        **config["extra_headers"],
    }

    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")

    if verbose:
        print(f"  Provider: GitHub Models")
        print(f"  Model: {model}")
        print(f"  Endpoint: {url}")
        print(f"  Prompt: {prompt[:100]}...")
        print(f"  Calling API...")

    try:
        with urllib.request.urlopen(req, timeout=180) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        error_body = e.read().decode("utf-8") if e.fp else "No details"
        print(f"ERROR: GitHub Models API returned HTTP {e.code}: {error_body}", file=sys.stderr)

        # If images endpoint fails, try chat/completions as fallback
        if e.code in (404, 400):
            if verbose:
                print("  Falling back to chat/completions endpoint...", file=sys.stderr)
            return call_github_chat(prompt, model, api_key, verbose)
        sys.exit(1)
    except urllib.error.URLError as e:
        print(f"ERROR: Could not connect to GitHub Models: {e.reason}", file=sys.stderr)
        sys.exit(1)


def call_github_chat(prompt, model, api_key, verbose=False):
    """Fallback: call GitHub Models via chat/completions endpoint."""
    url = "https://models.github.ai/inference/chat/completions"

    payload = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
        }
    ).encode("utf-8")

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")

    if verbose:
        print(f"  Fallback endpoint: {url}")

    try:
        with urllib.request.urlopen(req, timeout=180) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        error_body = e.read().decode("utf-8") if e.fp else "No details"
        print(f"ERROR: GitHub Models chat API returned HTTP {e.code}: {error_body}", file=sys.stderr)
        sys.exit(1)
    except urllib.error.URLError as e:
        print(f"ERROR: Could not connect to GitHub Models: {e.reason}", file=sys.stderr)
        sys.exit(1)


def call_openrouter(prompt, model, api_key, verbose=False):
    """Call OpenRouter API and return the response."""
    config = PROVIDERS["openrouter"]
    url = config["url"]

    payload = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
        }
    ).encode("utf-8")

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        **config["extra_headers"],
    }

    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")

    if verbose:
        print(f"  Provider: OpenRouter")
        print(f"  Model: {model}")
        print(f"  Prompt: {prompt[:100]}...")
        print(f"  Calling OpenRouter API...")

    try:
        with urllib.request.urlopen(req, timeout=120) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        error_body = e.read().decode("utf-8") if e.fp else "No details"
        print(f"ERROR: API returned HTTP {e.code}: {error_body}", file=sys.stderr)
        sys.exit(1)
    except urllib.error.URLError as e:
        print(f"ERROR: Could not connect to OpenRouter: {e.reason}", file=sys.stderr)
        sys.exit(1)


def extract_image_data(response_data, verbose=False):
    """Extract base64 image data from the API response.

    Handles multiple response formats:
    - OpenAI images/generations format: data[].b64_json or data[].url
    - Chat completions format: choices[].message.content with inline images
    """
    images_found = []

    try:
        # Format 1: Images API response (data array with b64_json)
        data_array = response_data.get("data", [])
        if data_array:
            for item in data_array:
                # b64_json field (standard OpenAI images response)
                b64 = item.get("b64_json", "")
                if b64:
                    images_found.append({"base64": b64, "mime": "image/png"})
                    continue

                # URL field — would need to download, skip for now
                url = item.get("url", "")
                if url and url.startswith("data:"):
                    extracted = extract_base64_from_url(url)
                    if extracted:
                        images_found.append({"base64": extracted["data"], "mime": extracted["mime"]})

            if images_found:
                return images_found

        # Format 2: Chat completions response
        choices = response_data.get("choices", [])
        if not choices:
            if not data_array:
                print("ERROR: No choices or data in API response", file=sys.stderr)
                if verbose:
                    print(f"  Full response: {json.dumps(response_data, indent=2)}", file=sys.stderr)
                sys.exit(1)
            return images_found

        message = choices[0].get("message", {})
        content = message.get("content", "")

        # Case 1: Content is a list (multimodal response)
        if isinstance(content, list):
            for part in content:
                if isinstance(part, dict):
                    # Check for inline_data (Gemini style)
                    if "inline_data" in part:
                        mime = part["inline_data"].get("mime_type", "image/png")
                        b64 = part["inline_data"].get("data", "")
                        if b64:
                            images_found.append({"base64": b64, "mime": mime})

                    # Check for image_url (OpenAI style)
                    elif part.get("type") == "image_url":
                        url_data = part.get("image_url", {}).get("url", "")
                        b64 = extract_base64_from_url(url_data)
                        if b64:
                            images_found.append({"base64": b64["data"], "mime": b64["mime"]})

                    # Check for type=image with base64
                    elif part.get("type") == "image":
                        b64 = part.get("data", part.get("base64", ""))
                        mime = part.get("mime_type", "image/png")
                        if b64:
                            images_found.append({"base64": b64, "mime": mime})

        # Case 2: Content is a string — look for base64 data URLs
        elif isinstance(content, str):
            pattern = r"data:(image/[a-zA-Z+]+);base64,([A-Za-z0-9+/=\s]+)"
            matches = re.findall(pattern, content)
            for mime, b64 in matches:
                b64_clean = b64.replace("\n", "").replace("\r", "").replace(" ", "")
                images_found.append({"base64": b64_clean, "mime": mime})

            # If no data URL found, check if the entire content looks like base64
            if not images_found:
                clean = content.strip().replace("\n", "").replace("\r", "")
                if len(clean) > 100 and re.match(r"^[A-Za-z0-9+/=]+$", clean):
                    images_found.append({"base64": clean, "mime": "image/png"})

    except (KeyError, IndexError, TypeError) as e:
        print(f"ERROR: Failed to parse API response: {e}", file=sys.stderr)
        if verbose:
            print(f"  Response structure: {json.dumps(response_data, indent=2)[:500]}", file=sys.stderr)
        sys.exit(1)

    return images_found


def extract_base64_from_url(url_string):
    """Extract base64 data from a data URL."""
    match = re.match(r"data:(image/[a-zA-Z+]+);base64,(.+)", url_string)
    if match:
        return {"mime": match.group(1), "data": match.group(2)}
    return None


def mime_to_extension(mime_type):
    """Convert MIME type to file extension."""
    mapping = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/jpg": ".jpg",
        "image/webp": ".webp",
        "image/gif": ".gif",
        "image/svg+xml": ".svg",
    }
    return mapping.get(mime_type, ".png")


def save_image(base64_data, output_path, verbose=False):
    """Decode base64 and save to file."""
    Path(output_path).parent.mkdir(parents=True, exist_ok=True)

    try:
        image_bytes = base64.b64decode(base64_data)
    except Exception as e:
        print(f"ERROR: Failed to decode base64 image data: {e}", file=sys.stderr)
        sys.exit(1)

    with open(output_path, "wb") as f:
        f.write(image_bytes)

    size_kb = len(image_bytes) / 1024
    if verbose:
        print(f"  Saved: {output_path} ({size_kb:.1f} KB)")

    return len(image_bytes)


def write_metadata(args, output_path, file_size, model_used, provider_used, full_prompt):
    """Write an accompanying metadata file."""
    meta_path = output_path + ".meta.md"
    size_str = (
        f"{file_size / 1024:.1f} KB"
        if file_size < 1024 * 1024
        else f"{file_size / (1024 * 1024):.1f} MB"
    )

    meta_content = f"""## Image: {os.path.basename(output_path)}

- **Dimensions**: {f"{args.width} x {args.height}px" if args.width and args.height else "Model default"}
- **Format**: {Path(output_path).suffix.upper().lstrip('.')}
- **File Size**: {size_str}
- **Alt Text**: {args.prompt}
- **Provider**: {provider_used}
- **Generated With**: {model_used}
- **Prompt Used**: {full_prompt}
- **Style**: {args.style or "None specified"}
- **Quality**: {args.quality}
"""

    with open(meta_path, "w") as f:
        f.write(meta_content)

    return meta_path


def main():
    args = parse_args()

    # Resolve provider
    provider = resolve_provider(args.provider)
    config = PROVIDERS[provider]

    # Get API key
    api_key = get_api_key(provider)

    # Resolve model
    model = args.model or config["default_model"]

    print(f"🎨 Generating image via {provider}...")

    # Build prompt
    full_prompt = build_prompt(args)

    if args.verbose:
        print(f"  Provider: {provider}")
        print(f"  Model: {model}")
        print(f"  Full prompt: {full_prompt}")

    # Call the appropriate API
    if provider == "github":
        response = call_github_models(full_prompt, model, api_key, args, args.verbose)
    else:
        response = call_openrouter(full_prompt, model, api_key, args.verbose)

    # Extract image
    images = extract_image_data(response, args.verbose)

    if not images:
        print("ERROR: No image data found in API response.", file=sys.stderr)
        print("The model may not have generated an image. Try:", file=sys.stderr)
        print(f"  - A different model (current: {model})", file=sys.stderr)
        print(f"  - A different provider (current: {provider})", file=sys.stderr)

        # Save the text response for debugging
        text_content = ""
        try:
            choices = response.get("choices", [])
            if choices:
                content = choices[0].get("message", {}).get("content", "")
                if isinstance(content, str):
                    text_content = content
                elif isinstance(content, list):
                    text_content = json.dumps(content, indent=2)
        except Exception:
            text_content = json.dumps(response, indent=2)

        if text_content and args.verbose:
            print(f"\n  Model text response:\n  {text_content[:500]}", file=sys.stderr)

        sys.exit(1)

    # Save the first image (primary output)
    image = images[0]
    output_path = args.output

    # Adjust extension if needed
    expected_ext = mime_to_extension(image["mime"])
    current_ext = Path(output_path).suffix.lower()
    if current_ext not in [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]:
        output_path = output_path + expected_ext

    file_size = save_image(image["base64"], output_path, args.verbose)

    # Write metadata if requested
    meta_path = None
    if args.metadata:
        meta_path = write_metadata(args, output_path, file_size, model, provider, full_prompt)

    # Output summary
    size_str = (
        f"{file_size / 1024:.1f} KB"
        if file_size < 1024 * 1024
        else f"{file_size / (1024 * 1024):.1f} MB"
    )
    print(f"✅ Image saved: {output_path} ({size_str})")
    if meta_path:
        print(f"📄 Metadata: {meta_path}")

    # Save additional images if multiple were generated
    if len(images) > 1:
        base = Path(output_path)
        for i, img in enumerate(images[1:], 2):
            extra_path = str(base.parent / f"{base.stem}_{i}{base.suffix}")
            save_image(img["base64"], extra_path, args.verbose)
            print(f"✅ Additional image saved: {extra_path}")

    # Return success
    print(json.dumps({"status": "success", "path": output_path, "size": file_size, "provider": provider}))


if __name__ == "__main__":
    main()
