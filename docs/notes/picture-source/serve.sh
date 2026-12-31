R=/tmp/gx/engine/root
rm -f $R/app/libggml-cpu-{sapphirerapids,cooperlake,zen4,icelake,cascadelake,skylakex,cannonlake}.so $R/app/libggml-vulkan.so
cd $R/app; exec $R/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 --library-path $R/app:$R/usr/lib/x86_64-linux-gnu $R/app/llama-server -m /tmp/gx/model/Qwen3.5-4B-Q4_0.gguf --mmproj /tmp/gx/model/mmproj-F16.gguf -c 8192 --port 8091 --host 127.0.0.1 --jinja
