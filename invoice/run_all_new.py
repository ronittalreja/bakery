import subprocess
import sys
import time

scripts = [
    "download_2023new.py",
    "download_2024new.py", 
    "download_2025new.py"
]

print("=" * 50)
print("Starting sequential download for receipt@mongini.in")
print("=" * 50)

for i, script in enumerate(scripts, 1):
    print(f"\n[{i}/{len(scripts)}] Running: {script}")
    print("-" * 50)
    
    try:
        result = subprocess.run(
            [sys.executable, script],
            check=True,
            capture_output=False
        )
        print(f"✓ {script} completed successfully")
        
        # Wait 30 seconds between scripts to avoid quota
        if i < len(scripts):
            print(f"\nWaiting 30 seconds before next script...")
            time.sleep(30)
            
    except subprocess.CalledProcessError as e:
        print(f"✗ {script} failed with error: {e}")
        print("Stopping execution due to error")
        sys.exit(1)

print("\n" + "=" * 50)
print("All scripts completed successfully!")
print("=" * 50)
