/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    // satori ships HarfBuzz as hb.wasm and loads it relative to its own
    // package; bundling it leaves the .wasm behind and text shaping fails at
    // runtime. Keeping it external makes it resolve from node_modules.
    serverComponentsExternalPackages: [
      'header-generator',
      'generative-bayesian-network',
      'satori',
      // Local background removal (MODNet): native ONNX runtime must not be bundled by webpack.
      '@huggingface/transformers',
      'onnxruntime-node',
      'onnxruntime-common',
    ],
    // Marking satori external (above) stops it being bundled, but Vercel's
    // output file tracing then does NOT follow the HarfBuzz .wasm into the
    // serverless function — so at runtime satori aborts with
    // "ENOENT ... harfbuzzjs/hb.wasm". Force-include the wasm + its package
    // (and satori) into the matchday routes that render with it.
    // Keep the serverless bundle under Vercel's 250 MB limit: other platforms' ONNX binaries and GPU providers.
    outputFileTracingExcludes: {
      '/api/matchday/*': [
        './node_modules/onnxruntime-node/bin/napi-v6/darwin/**',
        './node_modules/onnxruntime-node/bin/napi-v6/win32/**',
        './node_modules/onnxruntime-node/bin/napi-v6/linux/arm64/**',
        './node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime_providers_cuda.so',
        './node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime_providers_tensorrt.so',
      ],
    },
    outputFileTracingIncludes: {
      '/api/matchday/generate-v2': [
        // Local background removal: the Linux x64 ONNX runtime + the Transformers.js package.
        // (The CUDA / TensorRT provider libraries are excluded below: 260 MB we never use.)
        './node_modules/@huggingface/transformers/**',
        './node_modules/onnxruntime-common/**',
        './node_modules/onnxruntime-node/package.json',
        './node_modules/onnxruntime-node/dist/**',
        './node_modules/onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node',
        './node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1',
        './node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime_providers_shared.so',
        './node_modules/harfbuzzjs/**',
        './node_modules/satori/**',
        // fonts + BRIT logo are read from public/ at runtime (dynamic paths that
        // file tracing cannot see), so include them explicitly.
        './public/fonts/**',
        './public/brit_circle_black_gold.svg',
      ],
      '/api/matchday/preview': [
        // Local background removal: the Linux x64 ONNX runtime + the Transformers.js package.
        // (The CUDA / TensorRT provider libraries are excluded below: 260 MB we never use.)
        './node_modules/@huggingface/transformers/**',
        './node_modules/onnxruntime-common/**',
        './node_modules/onnxruntime-node/package.json',
        './node_modules/onnxruntime-node/dist/**',
        './node_modules/onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node',
        './node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1',
        './node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime_providers_shared.so',
        './node_modules/harfbuzzjs/**',
        './node_modules/satori/**',
        './public/fonts/**',
        './public/brit_circle_black_gold.svg',
      ],
      '/api/matchday/generate': [
        './node_modules/harfbuzzjs/**',
        './node_modules/satori/**',
      ],
    },
  },
  async headers() {
    return [
      {
        source: '/firebase-messaging-sw.js',
        headers: [
          { key: 'Service-Worker-Allowed', value: '/' },
          { key: 'Cache-Control', value: 'no-cache' },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
